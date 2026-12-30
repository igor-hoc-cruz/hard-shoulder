'use strict';
// Rival drivers. They use the same controls and the same physics as the player.
//   route     a smoothed line along the roads with a safe speed at every point
//   temper    when they get alongside somebody they may turn in and shunt
//   pacing    in the open city, rivals near the player drive honestly; only far ones are helped or held back, and less so near the finish
//   circuits  the second half of this file: a proper racing line round a closed loop, race craft, and no pacing at all

const Rivals = (() => {
  const GAP = 6, R = { list: [], pace: true };
  const p = {};

  // Turn a list of { e, dir } into a drivable line: { x, z, k (bend), v (safe speed), n }.
  // The line is held in place near `pins`, so it never trims off a stop.
  function line(legs, spec, from = 0, pins = []) {
    const xs = [], zs = [];
    legs.forEach((q, i) => {
      const n = Math.max(1, Math.round(q.e.len / GAP));
      for (let j = 0; j < n; j++) { const s = j / n * q.e.len; if (i === 0 && s < from) continue; World.at(q.e, q.dir > 0 ? s : q.e.len - s, 0, p); xs.push(p.x); zs.push(p.z); }
    });
    const last = legs[legs.length - 1]; World.at(last.e, last.dir > 0 ? last.e.len : 0, 0, p); xs.push(p.x); zs.push(p.z);
    const n = xs.length, held = xs.map((x, i) => pins.some(id => Math.hypot(World.nodes[id].x - x, World.nodes[id].z - zs[i]) < 14));
    // Pull the line tight, but keep it well off the walls: this cuts corners the way a racer would.
    for (let it = 0; it < 60; it++) for (let i = 1; i < n - 1; i++) {
      if (held[i]) continue;
      const x = xs[i] + ((xs[i - 1] + xs[i + 1]) / 2 - xs[i]) * 0.6, z = zs[i] + ((zs[i - 1] + zs[i + 1]) / 2 - zs[i]) * 0.6;
      if (World.sdf(x, z) < -5.5) { xs[i] = x; zs[i] = z; }
    }
    const v = new Float32Array(n), k = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2), h1 = Math.atan2(xs[i] - xs[a], zs[i] - zs[a]), h2 = Math.atan2(xs[b] - xs[i], zs[b] - zs[i]);
      k[i] = i > 1 && i < n - 2 ? angleTo(h1, h2) / (Math.hypot(xs[b] - xs[a], zs[b] - zs[a]) / 2 || 1) : 0;
      v[i] = Math.min(120, Math.sqrt(spec.slide * 0.74 / Math.max(Math.abs(k[i]), 1e-4)));
    }
    for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * 24 * GAP));
    return { x: xs, z: zs, k, v, n };
  }

  // Wander on from an edge, mostly straight ahead, for free driving and the wreck count.
  R.wander = (e, dir, metres) => {
    const legs = [{ e, dir }]; let len = e.len;
    while (len < metres) {
      const q = legs[legs.length - 1], node = q.dir > 0 ? q.e.b : q.e.a, i = q.dir > 0 ? q.e.n - 1 : 0, yaw = Math.atan2(q.e.tx[i] * q.dir, q.e.tz[i] * q.dir); let best = null, bs = -1;
      for (const id of World.nodes[node].edges) {
        const o = World.edges[id]; if (o === q.e || !o.lanes) continue;
        const d = o.a === node ? 1 : -1, j = d > 0 ? 0 : o.n - 1, bend = Math.abs(angleTo(yaw, Math.atan2(o.tx[j] * d, o.tz[j] * d))), s = G.rnd() * (bend < 0.6 ? 2 : bend < 1.8 ? 0.7 : 0.05) * (o.cls === 'highway' ? 1.5 : 1);
        if (s > bs) { bs = s; best = { e: o, dir: d }; }
      }
      if (!best) best = { e: q.e, dir: -q.dir };
      legs.push(best); len += best.e.len;
    }
    return legs;
  };

  R.make = def => {
    const c = Physics.make(def.car, 'rival', { name: def.name, def, paint: def.paint, count: 0 });
    c.ai = { line: null, i: 0, off: 0, aim: 0, think: G.rnd() * 0.2, attack: 0, cool: 4 + G.rnd() * 4, prey: null, stuck: 0, rev: 0, mood: G.rnd() * 60, lane: lerp(-5, 5, G.rnd()), def };
    return c;
  };
  // Drive from a road to each node in turn. Never doubles straight back unless there is no other way.
  R.plan = (c, edge, dir, stops, vary) => {
    const legs = [{ e: edge, dir }]; let at = dir > 0 ? edge.b : edge.a;
    for (const n of stops) { const last = legs[legs.length - 1].e; let part = World.route(at, n, { vary, block: e => e === last && at !== n }); if (!part.length && at !== n) part = World.route(at, n, { vary }); legs.push(...part); at = n; }
    R.follow(c, legs, 0, stops); R.rejoin(c);
  };
  R.follow = (c, legs, from, pins) => { c.ai.K = null; c.ai.legs = legs; c.ai.line = line(legs, c.spec, from, pins); c.ai.i = 0; c.ai.done = false; };
  // After a respawn, pick the line up again at the nearest point.
  R.rejoin = c => { const a = c.ai; if (!a.line) return; if (a.K) return settle(c); let b = 60, at = -1; const near = (i0, i1) => { for (let i = Math.max(0, i0); i < Math.min(a.line.n, i1); i++) { const d = Math.hypot(a.line.x[i] - c.pos.x, a.line.z[i] - c.pos.z); if (d < b) { b = d; at = i; } } };
    near(a.i - 15, a.i + 40); if (at < 0) { b = 1e9; near(0, a.line.n); } a.i = at;   // look close by first: a line can cross itself
    a.off = a.aim = 0; a.stuck = a.rev = 0; };
  // The player is somewhere else entirely: carry on from the road they are on.
  R.wanderFrom = (c, e, dir, s) => { R.follow(c, R.wander(e, dir, 2600), s); };

  function think(c, dt) {
    const a = c.ai, l = a.line, v = Math.max(8, c.speed), sx = Math.sin(c.yaw), cz = Math.cos(c.yaw); a.mood += dt;
    const right = o => -(o.pos.x - c.pos.x) * cz + (o.pos.z - c.pos.z) * sx, ahead = o => (o.pos.x - c.pos.x) * sx + (o.pos.z - c.pos.z) * cz;
    a.cool -= dt; a.attack -= dt;

    // Attack: go for whoever is alongside or just ahead, the player first.
    if (a.attack <= 0 && a.cool <= 0 && c.speed > 30 && c.shaken <= 0) {
      let prey = null, bd = 1e9;
      for (const o of G.cars) { if (o === c || o.wrecked || o.ghost > 0) continue; const f = ahead(o), r = right(o); if (f < -7 || f > 24 || Math.abs(r) > 13) continue; const d = Math.abs(f) + Math.abs(r) - (o.kind === 'player' ? 14 : 0); if (d < bd) { bd = d; prey = o; } }
      if (prey && G.rnd() < c.def.temper) { a.prey = prey; a.attack = 1.6 + G.rnd() * 1.4; }
      a.cool = lerp(7, 2.4, c.def.temper) + G.rnd() * 2;
    }
    const hunting = a.attack > 0 && a.prey && !a.prey.wrecked && a.prey.ghost <= 0;

    // Room either side of the line here, from the walls.
    const i = Math.min(l.n - 2, a.i + 2), nx = l.x[i + 1] - l.x[i], nz = l.z[i + 1] - l.z[i], nl = Math.hypot(nx, nz) || 1, rx = -nz / nl, rz = nx / nl;
    const room = s => { for (let m = 2; m <= 12; m += 2) if (World.sdf(l.x[i] + rx * s * m, l.z[i] + rz * s * m) > -2.2) return m - 2; return 12; };
    const maxR = room(1), maxL = -room(-1);
    let aim = clamp(a.lane, maxL, maxR);
    if (hunting) { const f = ahead(a.prey), r = right(a.prey); aim = a.off + r + Math.sign(r) * (Math.abs(f) < 5 ? 5 : -1.5); }

    // Dodge. Place everything ahead on the line first (metres along, metres to the side), then score side positions.
    const look = Math.min(l.n - 2, a.i + Math.ceil((30 + v * 2.3) / GAP)), things = [];
    const see = (t, w) => {
      if (Math.abs(t.pos.x - c.pos.x) > 260 || Math.abs(t.pos.z - c.pos.z) > 260) return;
      let q = -1, bd = 30 * 30; for (let m = a.i; m <= look; m++) { const dx = t.pos.x - l.x[m], dz = t.pos.z - l.z[m], d = dx * dx + dz * dz; if (d < bd) { bd = d; q = m; } }
      if (q < 0) return; const qx = l.x[q + 1] - l.x[q], qz = l.z[q + 1] - l.z[q], ql = Math.hypot(qx, qz) || 1, dx = t.pos.x - l.x[q], dz = t.pos.z - l.z[q];
      const f = (q - a.i) * GAP + (dx * qx + dz * qz) / ql, closing = v - (t.vel.x * qx + t.vel.z * qz) / ql; if (f < -5 || (closing < 3 && f > 10)) return;
      const cos = Math.abs(Math.cos(angleTo(t.yaw, Math.atan2(qx, qz)))), sin = Math.sqrt(1 - cos * cos);
      things.push({ when: Math.max(0, f - t.half.l - c.half.l) / Math.max(closing, 8), off: (-dx * qz + dz * qx) / ql, side: (-t.vel.x * qz + t.vel.z * qx) / ql, half: c.half.w + cos * t.half.w + sin * t.half.l, w });
    };
    for (const t of G.traffic) see(t, 30); for (const t of G.cars) if (t !== c && !(hunting && t === a.prey)) see(t, t.wrecked ? 26 : 5);
    let best = aim, bs = 1e9;
    for (let o = -14; o <= 14; o += 1.75) {
      const off = clamp(a.off + o, maxL, maxR); let cost = Math.abs(off - aim) * 0.4 + Math.abs(off - a.off) * 0.2;
      for (const m of [3, 6, 10]) { const q = Math.min(l.n - 2, a.i + m), qx = l.x[q + 1] - l.x[q], qz = l.z[q + 1] - l.z[q], ql = Math.hypot(qx, qz) || 1; if (World.rampH(l.x[q] - qz / ql * off, l.z[q] + qx / ql * off) > 0) cost += 30; }
      for (const t of things) {
        // Where the car will really be by then: it can only move over so fast.
        const mine = approach(a.off, off, 1 + 11 * t.when * t.when + 2 * t.when), gap = Math.abs(t.off + t.side * t.when - mine) - t.half;
        if (gap < 1.6) cost += t.w * Math.min(2.4, 1.6 - gap) * (1.4 - Math.min(1.1, t.when * 0.4));
      }
      if (cost < bs) { bs = cost; best = off; }
    }
    a.aim = best; a.threat = bs > 34;
  }

  // Pacing by distance to the player (metres of road, positive = ahead): skill first, engine power only beyond that.
  function pace(c) {
    const e = G.event, base = c.def.skill; let gap = 0, fade = 1;
    if (e && e.type === 'race' && G.player.dist !== undefined && c.dist !== undefined) { gap = G.player.dist - c.dist; fade = smooth(0, 900, Math.min(G.player.dist, c.dist)); }
    else if (e && e.type === 'race') return base; else { const pl = G.player; gap = (c.pos.x - pl.pos.x) * Math.sin(pl.yaw) + (c.pos.z - pl.pos.z) * Math.cos(pl.yaw); }
    // On a wreck count they come looking for the player: each holds its own spot in the pack around them.
    const pack = e && e.type === 'tally', spot = pack ? [14, 34, -12, 58, 24][G.cars.indexOf(c) % 5] : 0;
    const over = pack ? gap - spot : Math.sign(gap) * Math.max(0, Math.abs(gap) - 35), k = clamp(over / (pack ? 70 : 260), -1, 1) * fade * (R.pace ? 1 : 0);
    c.power = 1 - (k > 0 ? (pack ? 0.42 : 0.24) * k : 0.1 * k); if (e && e.t < 6) c.power = Math.max(1, c.power);
    return clamp(base - k * 0.1 - (Math.sin(c.ai.mood * 0.11) > 0.86 ? 0.05 : 0), 0.72, 1.02);
  }

  // Everyone, or only the one given (the autopilot).
  R.step = (dt, only) => {
    const K = (only || G.cars.find(c => c.kind === 'rival' && c.ai.K) || {}).ai; if (K && K.K) for (const c of only ? [only] : G.cars) locate(c, K.K);
    for (const c of only ? [only] : G.cars) {
      if (c.kind !== 'rival' || !c.ai.line) continue;
      const a = c.ai, l = a.line, k = c.ctl; if (c.loose) { k.throttle = 0; continue; } if (a.K) { race(c, dt); continue; }
      // Move along the line.
      let g = 0; while (a.i < l.n - 2 && g++ < 12) { const dx = l.x[a.i + 1] - c.pos.x, dz = l.z[a.i + 1] - c.pos.z, tx = l.x[a.i + 1] - l.x[a.i], tz = l.z[a.i + 1] - l.z[a.i]; if (dx * tx + dz * tz > 0) break; a.i++; }
      // Circling a point it cannot turn tightly enough to reach: skip past it.
      if (a.i !== a.wasI) { a.wasI = a.i; a.same = 0; } else if (c.speed > 6 && (a.same += dt) > 1.6) { a.i = Math.min(l.n - 2, a.i + 5); a.same = 0; }
      if (a.i >= l.n - 24 && a.loop) { const q = a.legs[a.legs.length - 1]; R.follow(c, R.wander(q.e, q.dir, 2600)); continue; }
      if (a.i >= l.n - 3) {   // ran out of line with stops still to make: plan again from here
        const e = G.event; if (e && e.type === 'race' && c.stop < e.stops.length && !a.loop) { const q = World.nearest(c.pos.x, c.pos.z), f = World.at(q.e, q.s, 0, p); R.plan(c, q.e, Math.cos(angleTo(c.yaw, Math.atan2(f.tx, f.tz))) >= 0 ? 1 : -1, e.stops.slice(c.stop).map(s => s.node)); continue; }
      }
      const ax = l.x[a.i], az = l.z[a.i], bx = l.x[a.i + 1] - ax, bz = l.z[a.i + 1] - az, bl = Math.hypot(bx, bz) || 1; a.off = (-(c.pos.x - ax) * bz + (c.pos.z - az) * bx) / bl;
      a.think -= dt; if (a.think <= 0) { think(c, 0.1 - a.think); a.think = 0.1; }
      const skill = pace(c), v = Math.max(6, c.speed);

      // Aim at a point ahead on the line, moved sideways by the chosen offset.
      const L = 9 + v * 0.42, j = Math.min(l.n - 2, a.i + Math.round(L / GAP) + 1), jx = l.x[j + 1] - l.x[j], jz = l.z[j + 1] - l.z[j], jl = Math.hypot(jx, jz) || 1;
      let off = approach(a.off, a.aim, L * 0.42), tx = l.x[j] - jz / jl * off, tz = l.z[j] + jx / jl * off;
      for (let q = 0; q < 4 && World.sdf(tx, tz) > -2.4; q++) { off *= 0.6; tx = l.x[j] - jz / jl * off; tz = l.z[j] + jx / jl * off; }
      const head = v > 8 ? Math.atan2(c.vel.x, c.vel.z) : c.yaw, err = angleTo(head, Math.atan2(tx - c.pos.x, tz - c.pos.z)), rate = 2 * v * Math.sin(clamp(err, -1.5, 1.5)) / L;
      const need = Math.abs(rate) * v; let steer = -rate * v / (c.sliding ? c.spec.slide * 0.8 : c.spec.grip);
      k.slide = need > c.spec.grip * 0.98 && v > 24; if (c.sliding && need < c.spec.grip * 0.55) { k.slide = false; steer = -c.slideDir * 0.5; }
      k.steer = clamp(steer, -1, 1);

      const safe = Math.min(l.v[Math.min(l.n - 1, a.i + 1)], l.v[Math.min(l.n - 1, a.i + 3)]) * (0.86 + 0.16 * skill) * (a.threat ? 0.8 : 1), over = v - safe;
      k.brake = over > 3 ? clamp(over / 10, 0.3, 1) : 0; k.throttle = over > 0 ? 0 : 1;
      if (k.brake && k.brake < 0.5 && Math.abs(k.steer) > 0.45) k.brake = 0.2;                            // do not dab into a slide by accident
      // Boost on straights, and to finish an attack.
      const straight = l.v[Math.min(l.n - 1, a.i + 12)] > 74; k.surge = !k.brake && c.nerve > (c.surging ? 1 : 45) && straight && !a.threat && (c.surging || a.attack > 0 || G.rnd() < c.def.nerve * 0.02);

      // Wedged against something: back out.
      if (Math.abs(c.speed) < 3 && G.state !== 'countdown') a.stuck += dt; else if (c.speed > 8) a.stuck = 0;
      if (a.stuck > 1.1 && a.rev <= 0) { a.rev = 1.3; a.stuck = 0; a.tries = (a.tries || 0) + 1; } if (c.speed > 20) a.tries = 0;
      if (a.rev > 0) { a.rev -= dt; k.throttle = 0; k.brake = 1; k.steer = Math.sign(err || 1); k.slide = k.surge = false; }
    }
  };
  // ---- closed circuits ---------------------------------------------------------------------------------------
  // Everyone shares one survey of the loop: a smooth reference line, the room either side of it, and six ways round.
  // Way 0 is the racing line (least bend within the full width); 1 to LANES keep to their own strip of road, left to right,
  // which is what gives a car somewhere to go when somebody else is on the racing line.
  const PITCH = 5, LANES = 5, EDGE = 2.2, PAD = 45, surveys = new WeakMap();

  // Metres into something you should not touch (positive = touching): walls, and any ramp standing on the road.
  const ramp = (x, z) => { for (const r of World.ramps) { if (r.kind === 'bridge') continue; const dx = x - r.x, dz = z - r.z; if (Math.abs(dx * r.dx + dz * r.dz) < r.len / 2 + 9 && Math.abs(dx * r.dz - dz * r.dx) < r.w / 2 + 1.9) return true; } return false; };

  function survey(loop) {
    if (surveys.has(loop)) return surveys.get(loop);
    let xs = [], zs = [];
    for (const l of loop.legs) { const m = Math.max(2, Math.round(l.e.len / PITCH)); for (let j = 0; j < m; j++) { const s = j / m * l.e.len; World.at(l.e, l.dir > 0 ? s : l.e.len - s, 0, p); xs.push(p.x); zs.push(p.z); } }
    // Round the corners off, then space the points evenly.
    for (let it = 0; it < 70; it++) for (let i = 0, n = xs.length; i < n; i++) { const a = (i + n - 1) % n, b = (i + 1) % n, x = xs[i] + ((xs[a] + xs[b]) / 2 - xs[i]) * 0.6, z = zs[i] + ((zs[a] + zs[b]) / 2 - zs[i]) * 0.6; if (World.sdf(x, z) < -6) { xs[i] = x; zs[i] = z; } }
    const cum = [0], m = xs.length; for (let i = 0; i < m; i++) cum.push(cum[i] + Math.hypot(xs[(i + 1) % m] - xs[i], zs[(i + 1) % m] - zs[i]));
    const n = Math.round(cum[m] / PITCH / 8) * 8, step = cum[m] / n, F = () => new Float32Array(n), K = { n, step, len: cum[m], x: F(), z: F(), tx: F(), tz: F(), lo: F(), hi: F(), ways: [] };
    for (let i = 0, j = 0; i < n; i++) { const s = i * step; while (cum[j + 1] < s) j++; const t = (s - cum[j]) / (cum[j + 1] - cum[j]); K.x[i] = lerp(xs[j], xs[(j + 1) % m], t); K.z[i] = lerp(zs[j], zs[(j + 1) % m], t); }
    for (let i = 0; i < n; i++) { const a = (i + n - 1) % n, b = (i + 1) % n, dx = K.x[b] - K.x[a], dz = K.z[b] - K.z[a], d = Math.hypot(dx, dz); K.tx[i] = dx / d; K.tz[i] = dz / d; }
    // The widest clear run across the road at each point.
    for (let i = 0; i < n; i++) {
      const ok = o => { const x = K.x[i] - K.tz[i] * o, z = K.z[i] + K.tx[i] * o; return World.sdf(x, z) < -EDGE && !ramp(x, z); }; let from = null, best = -1;
      for (let o = -18; o <= 18.5; o += 0.5) { if (o <= 18 && ok(o)) { if (from === null) from = o; } else if (from !== null) { if (o - 0.5 - from > best) { best = o - 0.5 - from; K.lo[i] = from; K.hi[i] = o - 0.5; } from = null; } }
    }
    const strip = (a, b) => { const lo = F(), hi = F(); for (let i = 0; i < n; i++) { let l = -99, h = 99; for (let d = -1; d <= 1; d++) { const j = (i + d + n) % n; l = Math.max(l, K.lo[j]); h = Math.min(h, K.hi[j]); } if (h < l) h = l = (h + l) / 2; lo[i] = lerp(l, h, a); hi[i] = lerp(l, h, b); } return way(K, lo, hi); };
    K.ways.push(strip(0.015, 0.985)); for (let k = 0; k < LANES; k++) K.ways.push(strip(k / LANES, (k + 1) / LANES));
    // rules.js and the respawn read `line`: the racing line, running on past the start so that it never ends.
    const w = K.ways[0], round = a => Array.from({ length: n + PAD }, (_, i) => a[i % n]); K.line = { x: round(w.x), z: round(w.z), k: round(w.k), n: n + PAD };
    surveys.set(loop, K); return K;
  }

  // The path of least bend between two edges, coarse steps first so that long curves settle too.
  function way(K, lo, hi) {
    const n = K.n, lat = new Float32Array(n), x = new Float32Array(n), z = new Float32Array(n), put = i => { x[i] = K.x[i] - K.tz[i] * lat[i]; z[i] = K.z[i] + K.tx[i] * lat[i]; };
    for (let i = 0; i < n; i++) { lat[i] = (lo[i] + hi[i]) / 2; put(i); }
    for (const [g, times] of [[8, 260], [4, 200], [2, 140], [1, 90]]) {
      for (let it = 0; it < times; it++) for (let i = 0; i < n; i += g) {
        const a = (i - 2 * g + n) % n, b = (i - g + n) % n, c = (i + g) % n, d = (i + 2 * g) % n;
        const gx = x[a] - 4 * x[b] + 6 * x[i] - 4 * x[c] + x[d], gz = z[a] - 4 * z[b] + 6 * z[i] - 4 * z[c] + z[d];
        lat[i] = clamp(lat[i] - (-gx * K.tz[i] + gz * K.tx[i]) / 6 * 1.4, lo[i], hi[i]); put(i);
      }
      if (g > 1) for (let i = 0; i < n; i += g) for (let j = 1; j < g; j++) { const q = (i + j) % n; lat[q] = clamp(lerp(lat[i], lat[(i + g) % n], j / g), lo[q], hi[q]); put(q); }
    }
    // Bend (positive to the right), spacing, direction, slope, and how sharply the road falls away.
    const w = { lat, x, z, k: new Float32Array(n), ds: new Float32Array(n), tx: new Float32Array(n), tz: new Float32Array(n), up: new Float32Array(n), crest: new Float32Array(n) }, y = i => World.ground(x[(i + n) % n], z[(i + n) % n]), raw = new Float32Array(n);
    for (let i = 0; i < n; i++) { const a = (i + n - 1) % n, b = (i + 1) % n, d1 = Math.hypot(x[i] - x[a], z[i] - z[a]), d2 = Math.hypot(x[b] - x[i], z[b] - z[i]); w.ds[i] = d2; raw[i] = -angleTo(Math.atan2(x[i] - x[a], z[i] - z[a]), Math.atan2(x[b] - x[i], z[b] - z[i])) / ((d1 + d2) / 2); const h = Math.hypot(x[b] - x[a], z[b] - z[a]); w.tx[i] = (x[b] - x[a]) / h; w.tz[i] = (z[b] - z[a]) / h; const s = w.ds[i] * 2; w.up[i] = (y(i + 2) - y(i - 2)) / (2 * s); w.crest[i] = Math.max(0, -(y(i + 2) - 2 * y(i) + y(i - 2)) / (s * s)); }
    for (let i = 0; i < n; i++) w.k[i] = (raw[(i + n - 1) % n] + 2 * raw[i] + raw[(i + 1) % n]) / 4;
    return w;
  }

  // How fast this driver takes this car round each way: cornering from its slide and grip, braking from its brakes, both short of
  // the limit by an amount set by skill. Over a crest the tyres carry less, so a bend there is taken slower.
  R.craft = skill => clamp((skill - 0.8) / 0.2, 0, 1);
  function speeds(K, spec, skill) {
    const q = R.craft(skill), side = spec.slide * lerp(0.64, 0.84, q), hold = spec.grip * lerp(0.84, 0.95, q), stop = spec.brake * lerp(0.6, 0.84, q), n = K.n;
    return K.ways.map(w => {
      const v = new Float32Array(n), t = new Float32Array(n + 1);
      for (let i = 0; i < n; i++) { let bend = 0; for (let d = 0; d < 10; d++) bend = Math.max(bend, Math.abs(w.k[(i + d) % n])); const load = w.crest[i] / TUNE.gravity * smooth(0.002, 0.012, bend), f = a => Math.sqrt(a / (Math.abs(w.k[i]) + a * load + 1e-5)), fast = f(side); v[i] = Math.min(130, fast > 25 ? fast : Math.max(Math.min(25, fast), f(hold))); }
      for (let i = 2 * n - 1; i >= 0; i--) { const j = i % n; v[j] = Math.min(v[j], Math.sqrt(v[(j + 1) % n] ** 2 + 2 * Math.max(8, stop + 7.2 * w.up[j]) * w.ds[j])); }
      for (let i = 0; i < n; i++) t[i + 1] = t[i] + w.ds[i] / Math.min(v[i], spec.top);
      return { v, t };
    });
  }

  R.circuit = (c, loop) => {
    const a = c.ai, K = survey(loop), d = a.def = c.def || a.def; a.K = K; a.line = K.line; a.speeds = speeds(K, c.spec, d.skill); a.loop = false; c.power = 1;
    a.react = lerp(0.17, 0.07, R.craft(d.skill)); a.age = 0; a.slip = 0; a.attack = 0; a.cool = G.rnd() * 3; a.guard = -1; a.hold = 0; a.grudge = null; settle(c);
  };
  function settle(c) { const a = c.ai, q = locate(c, a.K, true); a.i = q.i; a.pick = 0; a.d = q.lat - a.K.ways[0].lat[q.i]; a.dv = 0; a.cap = a.capped = 1e3; a.run = 0; a.stuck = a.rev = 0; a.think = 0; }
  bus.on('respawn', d => { const c = d.car; c.backAt = G.time; if (c.ai && c.ai.K) settle(c); });
  // Taken down by somebody: remember it for a while.
  bus.on('wreck', d => { if (d.by && d.by !== d.car && d.car.ai) d.car.ai.grudge = { who: d.by, until: G.time + 22 }; });

  // Where a car is on the loop: sample i, fraction f, metres right of the reference line, and its speed along and across.
  function locate(c, K, afresh) {
    const n = K.n, x = c.pos.x, z = c.pos.z, on = i => (x - K.x[i]) * K.tx[i] + (z - K.z[i]) * K.tz[i]; let q = c.loc;
    if (!q || q.K !== K) { q = c.loc = { K, i: 0, f: 0, lat: 99, v: 0, w: 0, ds: 0, see: new Float32Array(6) }; afresh = true; }
    for (;;) {
      if (afresh) { let b = 1e9; for (let i = 0; i < n; i++) { const d = (K.x[i] - x) ** 2 + (K.z[i] - z) ** 2; if (d < b) { b = d; q.i = i; } } }
      let i = q.i, g = 0; while (g++ < 8 && on((i + 1) % n) > 0) i = (i + 1) % n; if (g === 1) while (g++ < 9 && on(i) < 0) i = (i + n - 1) % n;
      const j = (i + 1) % n, a = Math.max(0, on(i)), b = Math.max(1e-3, -on(j)), f = clamp(a / (a + b), 0, 1), tx = lerp(K.tx[i], K.tx[j], f), tz = lerp(K.tz[i], K.tz[j], f);
      q.i = i; q.f = f; q.lat = -(x - lerp(K.x[i], K.x[j], f)) * tz + (z - lerp(K.z[i], K.z[j], f)) * tx; q.v = c.vel.x * tx + c.vel.z * tz; q.w = -c.vel.x * tz + c.vel.z * tx;
      if (afresh || Math.abs(q.lat) < 40) return q; afresh = true;
    }
  }
  const on = (arr, n, u) => { const i = Math.floor(u), f = u - i, a = ((i % n) + n) % n; return arr[a] + (arr[(a + 1) % n] - arr[a]) * f; };
  const gapTo = (K, me, o) => { let d = o.i + o.f - me.i - me.f; if (d > K.n / 2) d -= K.n; else if (d < -K.n / 2) d += K.n; return d * K.step; };

  // Several times a second: choose a way round, how close to run to the car in front, and whether to have a go at somebody.
  const AHEAD = [0.3, 0.6, 1, 1.5, 2.1], around = [];
  function plot(c) {
    const a = c.ai, D = a.def, K = a.K, n = K.n, q = c.loc, i = q.i, u = i + q.f, v = Math.max(10, c.speed), dt = a.react, ways = K.ways, free = a.speeds[a.pick].v[i], racing = c.speed > 25 && a.age > 6;
    let run = 0; while (run < 60 && a.speeds[0].v[(i + run) % n] > Math.min(v + 2, c.spec.top)) run++; a.run = run * K.step;
    let bend = 0, turn = -1; for (let d = 0; d < 34; d++) { const k = ways[0].k[(i + d) % n]; if (Math.abs(k) > 0.011 && Math.abs(k) > Math.abs(bend) * 1.2) { bend = k; turn = d; } }
    const corner = Math.abs(ways[0].k[i]) > 0.008 || Math.abs(ways[0].k[(i + 4) % n]) > 0.008, exit = Math.abs(ways[0].k[i]) > 0.006 && Math.abs(ways[0].k[(i + 5) % n]) < Math.abs(ways[0].k[i]) * 0.7;

    // Everybody near enough to matter, and where they will be over the next two seconds. Whoever is on the racing line is taken to
    // stay on it; anybody else to keep their share of the road.
    around.length = 0;
    for (const o of G.cars) {
      const l = o.loc; if (o === c || !l || l.K !== K) continue; const ds = gapTo(K, q, l); if (ds < -34 || ds > 200) continue;
      if (!o.wrecked && (o.ghost > 0.3 || c.ghost > 0.5)) continue;   // just back on the road: cars pass through each other
      l.ds = ds; l.still = o.wrecked || (l.v < v * 0.4 && v > 18); const online = !o.wrecked && Math.abs(l.lat - ways[0].lat[l.i]) < 2.2, ou = l.i + l.f, share = (l.lat - K.lo[l.i]) / Math.max(4, K.hi[l.i] - K.lo[l.i]);
      for (let t = 0; t < 5; t++) { const at = ou + l.v * AHEAD[t] / K.step; l.see[t] = o.wrecked ? l.lat + l.w * AHEAD[t] * 0.6 : (online ? on(ways[0].lat, n, at) + l.lat - ways[0].lat[l.i] : lerp(on(K.lo, n, at), on(K.hi, n, at), share)) + l.w * Math.min(AHEAD[t], 0.5) * 0.4; }
      around.push(o);
    }

    // Cover the inside once into a corner when somebody is right behind.
    a.hold -= dt; const key = turn < 0 ? -1 : (i + turn) % n;
    if (turn > 9 && a.hold <= 0 && Math.abs(key - a.guard) > 12) for (const o of around) if (!o.wrecked && o.loc.ds < -4 && o.loc.ds > -15 && o.loc.v > q.v - 1) { a.guard = key; if (G.rnd() < 0.25 + 0.6 * D.temper) { a.hold = 1.7; a.cover = bend > 0 ? LANES - 1 : 2; } break; }

    const span = Math.min(34, Math.ceil((45 + v * 1.4) / K.step)), took = m => { const t = a.speeds[m].t, e = i + span; return e < n ? t[e] - t[i] : t[n] - t[i] + t[e - n]; }, base = took(0);
    let best = 0, low = 1e9, bestCap = 1e3;
    for (let m = 0; m <= LANES; m++) {
      const lat = ways[m].lat, off = q.lat - lat[i], pace = Math.min(a.speeds[m].v[(i + 2) % n], v + 6); let cost = took(m) - base + (m === a.pick ? 0 : 0.05) + (a.hold > 0 && m === a.cover ? -0.45 : 0), cap = 1e3;
      // Moving over takes time: a way that swings across faster than the car can follow would put it in the wall.
      const left = s => Math.sign(off) * Math.max(0, Math.abs(off) - 7 * s);
      if (Math.abs(off) > 3) for (const s of AHEAD) { const at = u + v * s / K.step, y = on(lat, n, at) + left(s), over = Math.max(on(K.lo, n, at) - y, y - on(K.hi, n, at)); if (over > 0) cost += over * 0.3; }
      for (const o of around) {
        const l = o.loc, W = c.half.w + o.half.w, L = c.half.l + o.half.l, pad = o.wrecked ? 1.9 : corner ? 1.1 : 0.7, sure = l.ds > 0 || Math.abs(l.ds) < L ? 1 : 0.35, mine = l.ds < 0 ? v : pace;
        for (let t = 0; t < 5; t++) {
          const s = AHEAD[t], ds = l.ds + (l.v - mine) * s; if (Math.abs(ds) > L + (l.still ? 4 : 1.2)) continue;
          const side = Math.abs(on(lat, n, u + mine * s / K.step) + left(s) - l.see[t]) - W;
          if (side < pad) cost += sure * (pad - Math.max(side, -W)) * (o.wrecked ? 1.3 : 0.3) * (1.3 - 0.45 * s);
        }
        // Catching somebody on this way round. Close behind is a tow; closer than that it is a queue, and it costs.
        if (l.ds > 0 && l.ds < 190) {
          const closing = Math.max(pace - l.v, l.ds < 26 ? 3 : 0.1), when = Math.max(0, l.ds - L) / closing; if (when > (l.still ? 3 : 2.2)) continue;
          const k = Math.min(4, Math.round(when * 2)), side = Math.abs(on(lat, n, u + pace * when / K.step) - (l.still ? l.lat + l.w * when * 0.6 : l.see[k])) - W;
          if (side < (l.still ? 1.6 : 0.35)) {
            if (l.still) cost += 2.2 * (1 - when / 4); else cost += when > 0.9 && run > 12 ? -0.03 : 0.3 * (1.6 - when);
            if (!(a.attack > 0 && a.prey === o)) cap = Math.min(cap, l.still ? Math.max(16, l.v + Math.max(0, l.ds - 14) * 0.9) : l.v + Math.max(-4, l.ds - L - lerp(3.4, 1.4, D.temper)) * 1.3);
          }
        }
      }
      if (cost < low) { low = cost; best = m; bestCap = cap; }
    }
    a.risk = low;
    if (best !== a.pick) { a.d += ways[a.pick].lat[i] - ways[best].lat[i]; a.pick = best; }
    a.cap = bestCap;

    // Pick a moment to lean on somebody: they are alongside, and there is a wall on their far side or the corner is throwing them wide.
    a.cool -= dt;
    if (a.attack <= 0 && a.cool <= 0 && racing && c.shaken <= 0 && c.ghost <= 0) {
      let prey = null, top = lerp(1.25, 0.62, D.temper);
      for (const o of around) {
        const l = o.loc, dl = l.lat - q.lat, W = c.half.w + o.half.w; if (o.wrecked || o.ghost > 0 || l.still || l.v < 20 || G.time - (o.backAt === undefined ? -99 : o.backAt) < 4) continue;
        if (l.ds < -3.5 || l.ds > 13 || Math.abs(dl) > 8) continue; let hunters = 0; for (const h of G.cars) if (h !== c && h.ai && h.ai.attack > 0 && h.ai.prey === o) hunters++; if (hunters >= 2) continue;
        const beside = l.ds < 4.5 && Math.abs(dl) > W * 0.8, room = dl > 0 ? K.hi[l.i] - l.lat : l.lat - K.lo[l.i];
        let s = beside ? 0.35 + (room < 4.5 ? 0.55 : 0) + (exit && (ways[0].k[i] > 0 ? dl < 0 : dl > 0) ? 0.45 : 0) : Math.abs(dl) < 2 && q.v > l.v + 1.5 ? (corner ? 0.55 : 0.3) : 0;
        if (!s) continue; if (a.grudge && a.grudge.who === o && G.time < a.grudge.until) s += 0.45; s += (c.spec.mass / o.spec.mass - 1) * 0.15 + G.rnd() * 0.3;
        if (s > top) { top = s; prey = o; }
      }
      if (prey) { a.prey = prey; a.attack = 0.8 + 0.7 * D.temper; a.cool = lerp(9, 3.2, D.temper) + G.rnd() * 3; } else a.cool = 0.15;
    }
    // Now and then a person gets it slightly wrong.
    if (a.slip > 0) a.slip -= dt; else if (racing && G.rnd() < dt * (1.015 - D.skill) * 0.38) { a.slip = 0.7 + G.rnd() * 0.9; a.slipKind = G.rnd() * 3 | 0; }
    // Surge down the straights: the freer they are with nerve, the shorter a straight they will spend it on.
    const wants = c.surging ? c.nerve > 0.5 && a.run > v * 0.45 : c.nerve > lerp(75, 22, D.nerve) && a.run > v * lerp(2.4, 1.2, D.nerve); a.boost = wants && a.cap > v + 1 && v < c.spec.top * TUNE.surge.top - 1;
  }

  function race(c, dt) {
    const a = c.ai, D = a.def, K = a.K, n = K.n, q = c.loc, k = c.ctl, sp = c.spec, live = G.state !== 'countdown' && G.state !== 'menu', v = Math.hypot(c.vel.x, c.vel.z), vr = Math.max(7, v); a.i = q.i; c.power = 1;
    if (live) a.age += dt; a.attack -= dt; a.think -= dt; if (a.think <= 0) { plot(c); a.think += a.react; }
    const i = q.i, u = i + q.f, w = K.ways[a.pick], lat = on(w.lat, n, u), P = a.speeds[a.pick].v;

    // Slide across to the chosen way at a believable rate, or into whoever is being shunted.
    let want = -clamp(a.d * 1.5, -1, 1) * Math.min(9, 1 + v * 0.16), snap = 16, vt = Math.min(on(P, n, u + v * 0.12 / w.ds[i]), on(P, n, u + 1)); const prey = a.prey, hunt = a.attack > 0 && prey && !prey.wrecked && prey.ghost <= 0 && prey.loc;
    if (hunt) {
      const ds = gapTo(K, q, prey.loc), dl = prey.loc.lat - q.lat; if (ds < -6 || ds > 18 || Math.abs(dl) > 10 || c.shaken > 0 || (prey.lastHit && prey.lastHit.by === c && G.time - prey.lastHit.t < 0.05)) a.attack = 0;
      else if (Math.abs(ds) < 4.6 && Math.abs(dl) > c.half.w) { want = Math.sign(dl) * lerp(6, 11, D.temper); snap = 60; a.cap = Math.max(20, prey.loc.v + ds * 2 + 2); } else { want = clamp(dl * 2, -7, 7); snap = 34; a.cap = 1e3; }
    }
    a.dv = approach(a.dv, want, snap * dt); a.d += a.dv * dt;
    for (const s of AHEAD) {   // the road ahead may narrow on this side: start moving over in time
      const at = u + v * s / K.step, y = on(w.lat, n, at), l = on(K.lo, n, at) - y, h = on(K.hi, n, at) - y; if (a.d + 5 * s < l) a.dv = Math.max(a.dv, Math.min(16, (l - a.d) / s)); if (a.d - 5 * s > h) a.dv = Math.min(a.dv, Math.max(-16, (h - a.d) / s));
    }
    const lo = on(K.lo, n, u) - lat, hi = on(K.hi, n, u) - lat; if (a.d < lo) { a.d = Math.min(lo, a.d + 12 * dt); a.dv = Math.max(0, a.dv); } if (a.d > hi) { a.d = Math.max(hi, a.d - 12 * dt); a.dv = Math.min(0, a.dv); }
    let off = q.lat - lat - a.d; if (Math.abs(off) > 2) { a.d += off - Math.sign(off) * 2; off = Math.sign(off) * 2; }   // knocked away: start again from here

    // Steer along the bend ahead, corrected for being off the line or pointing the wrong way.
    const tx = on(w.tx, n, u), tz = on(w.tz, n, u), roll = v > 7 && c.speed > 0, head = roll ? Math.atan2(c.vel.x, c.vel.z) : c.yaw, wrong = angleTo(head, Math.atan2(tx, tz)), kf = on(w.k, n, u + v * 0.13 / w.ds[i]);
    const slip = a.slip > 0 ? a.slipKind : -1, lean = slip === 1 ? -Math.sign(kf) * 1.6 : 0, aimed = clamp((a.dv - 2.2 * (off - lean)) / vr, -0.42, 0.42);
    const rate = v * kf / clamp(1 - kf * a.d, 0.6, 1.6) + 4.6 * (aimed - wrong), need = Math.abs(rate) * v; let steer;
    if (c.sliding) {
      steer = c.slideDir * (rate * c.slideDir * Math.max(v, 16) / sp.slide - 0.5) / 0.6; k.slide = rate * c.slideDir * v > sp.grip * 0.55;
      if (!k.slide) steer = -c.slideDir * 0.5;
    } else { steer = rate / Math.min(sp.grip / Math.max(v, 1), 1.9 * Math.min(1, Math.max(v, 1.5) / 9)); k.slide = v > 24 && need > sp.grip * 0.97 && Math.abs(kf) > 0.004 && rate * kf > 0; }
    k.steer = clamp(steer, -1, 1);

    if (slip === 0) vt *= 1.07; vt = Math.min(vt, a.cap); if (need > sp.slide * 1.15 && v > 22) vt = Math.min(vt, v - 3);
    const over = v - vt; k.brake = over > 0.6 ? clamp(0.25 + over * 0.16, 0, 1) : 0; k.throttle = slip === 2 || over > 0.2 ? 0 : over > -1.5 ? 0.6 : 1;
    if (k.brake > 0.24 && !c.sliding && Math.abs(k.steer) > 0.44 && need < sp.grip * 0.8) k.brake = 0.24;   // do not dab into a slide by accident
    k.surge = !!a.boost && !k.brake && slip !== 2 && Math.abs(wrong) < 0.4;
    if (!live) { k.throttle = 1; k.brake = 0; k.surge = false; return; }

    // Pointing the wrong way, or wedged: turn round, backing out first if there is something in the way.
    if (Math.abs(wrong) > 1.5 && v < 14) { k.steer = -Math.sign(wrong); k.throttle = 0.7; k.brake = 0; k.slide = k.surge = false; }
    if (Math.abs(c.speed) < 3) a.stuck += dt; else if (c.speed > 8) a.stuck = 0;
    if (a.stuck > 0.8 && a.rev <= 0) { a.rev = 1; a.stuck = 0; a.back = Math.sign(wrong || off || 1); }
    if (a.rev > 0) { a.rev -= dt; k.throttle = 0; k.brake = 1; k.steer = a.back; k.slide = k.surge = false; }
  }
  R.survey = survey;

  // How far a car still has to drive along its line.
  R.left = c => (c.ai.line.n - c.ai.i) * GAP;
  R.line = line;
  return R;
})();
