'use strict';
// Ordinary traffic: people going about their day. They only exist in a ring around the player, spawned out of sight.
//   temper    hurried, average or careful: sets pace, following time, how hard they brake and how soon they change lane
//   road      each car follows its lane (`off` is metres right of the lane's middle), keeps a time gap, signals, then moves over
//   junction  nobody enters until the light, the space beyond and everybody whose path crosses theirs all say yes
//   fright    a racer coming fast makes them brake, edge over, lean on the horn, or freeze
// Once hit they become loose bodies (physics.js) and stop being driven. The rest steer round them.

const Traffic = (() => {
  const NEAR = 170, OUT = 440;                      // spawn no closer than, forget beyond
  const T = { density: 1, signals: true, focus: null, max: 46, out: OUT, blind: false };   // blind: nobody brakes for a wreck (Gridlock)
  const THINK = 10;                                 // steps between one driver's decisions
  const types = [], p = {}, p2 = {}; let tick = 0, total = 0;
  for (const id in TRAFFIC) { total += TRAFFIC[id].share; types.push([id, total]); }
  // pace: share of the usual speed. gap: seconds behind the car in front. go, stop: comfortable pull and braking. wait: seconds to react when a queue moves.
  const TEMPERS = [
    { name: 'hurried', share: 0.25, pace: 1.16, gap: 0.95, go: 3.6, stop: 3.4, wait: 0.25, freeze: 0.08 },
    { name: 'average', share: 0.5, pace: 1, gap: 1.4, go: 2.7, stop: 2.7, wait: 0.5, freeze: 0.15 },
    { name: 'careful', share: 0.25, pace: 0.84, gap: 2, go: 2, stop: 2.2, wait: 0.85, freeze: 0.3 },
  ];
  const long = c => c.half.l > 3;                   // these keep off the hill roads

  const mid = (e, lane) => (lane + 0.5) * e.laneW;
  const lanePos = (e, d, lane, s, out, off = 0) => World.at(e, d > 0 ? s : e.len - s, (mid(e, lane) + off) * d, out);   // s runs the way the car travels
  const ends = (e, d) => (d > 0 ? e.b : e.a);
  const yawAt = (e, d, end) => { const i = (d > 0) === end ? e.n - 1 : 0; return Math.atan2(e.tx[i] * d, e.tz[i] * d); };   // direction of travel at the start or end of a road

  // How far from its node each road stops being junction: 21 m, or further where roads meet at a sharp angle, so that nobody
  // waits at the line in the path of somebody turning.
  for (const e of World.edges) if (e.lanes) e.cut = [e.a, e.b].map((id, end) => {
    const others = World.nodes[id].edges.map(i => World.edges[i]).filter(o => o !== e && o.lanes); let s = 21;
    for (; s < 48; s++) if (!others.some(o => { for (const y of [-1, 1]) { World.at(e, end ? e.len - s : s, y * (e.lanes * e.laneW - 0.5), p); for (let j = 0; j < Math.min(o.n, 16); j++) { const i = o.a === id ? j : o.n - 1 - j; if (Math.hypot(o.x[i] - p.x, o.z[i] - p.z) < o.lanes * o.laneW + 4.5) return true; } } return false; })) break;
    return s;
  });
  const first = (e, d) => e.cut[d > 0 ? 0 : 1], last = (e, d) => e.len - e.cut[d > 0 ? 1 : 0];   // where the lane begins and where its stop line is, in the direction of travel

  // ---- lights ------------------------------------------------------------------------------------------------
  // Each junction gives its two directions (three, where the side roads are at an angle) turns: green, amber, then a moment with everybody on red. Highways get the longer green.
  const signal = {}, SIDE = 7, AMBER = 2.2, CLEAR = 1;
  for (const id in World.nodes) {
    const n = World.nodes[id], es = n.edges.map(i => World.edges[i]).filter(e => e.lanes);
    if (es.length < 3) continue;
    const ang = e => { const i = e.a === id ? 0 : e.n - 1; return Math.atan2(e.tx[i], e.tz[i]); }, main = es.find(e => e.cls === 'highway') || es[0], g = {};
    for (const e of es) { const d = Math.abs(angleTo(ang(main), ang(e))); g[e.id] = Math.min(d, Math.PI - d) < Math.PI / 4 ? 0 : 1; }
    const cross = es.filter(e => g[e.id] === 1), out = e => ang(e) + (e.a === id ? 0 : Math.PI), split = cross.length === 2 && Math.abs(angleTo(out(cross[0]), out(cross[1]))) < 1.75; if (split) g[cross[1].id] = 2;   // side roads that do not face each other would only get in each other's way
    signal[id] = { g, green: [main.cls === 'highway' ? 10 : 7, SIDE, ...(split ? [SIDE] : [])], off: (n.x * 7 + n.z * 3) % 13 };
  }
  T.light = (node, e) => {
    const s = signal[node]; if (!s || !T.signals) return 'green';
    let cyc = 0; for (const n of s.green) cyc += n + AMBER + CLEAR; let t = (((G.time + s.off) % cyc) + cyc) % cyc; const mine = s.g[e.id] || 0; for (let k = 0; k < mine; k++) t -= s.green[k] + AMBER + CLEAR;
    return t < 0 ? 'red' : t < s.green[mine] ? 'green' : t < s.green[mine] + AMBER ? 'amber' : 'red';
  };
  T.green = (node, e) => T.light(node, e) === 'green';

  // ---- ways across a junction --------------------------------------------------------------------------------
  const CUT = 14, moves = new Map(), clashes = new Map(), list = [];
  // The curve from one lane to another. side: -1 left, 0 on, 1 right, -2 back the way it came. v: speed it can be taken at in comfort.
  function move(e, d, lane, e2, d2, lane2) {
    const key = `${e.id},${d},${lane},${e2.id},${d2},${lane2}`; let m = moves.get(key); if (m) return m;
    lanePos(e, d, lane, last(e, d), p); lanePos(e2, d2, lane2, first(e2, d2), p2);
    const hx = p.tx * d, hz = p.tz * d, gx = p2.tx * d2, gz = p2.tz * d2, span = Math.hypot(p2.x - p.x, p2.z - p.z), turn = angleTo(Math.atan2(hx, hz), Math.atan2(gx, gz)), th = Math.abs(turn);
    const h = th < 0.05 ? span / 3 : 4 / 3 * Math.tan(th / 4) * span / (2 * Math.sin(th / 2));   // handles that make the curve close to an arc
    m = { id: list.length, node: ends(e, d), e, d, lane, e2, d2, lane2, x: [p.x, p.x + hx * h, p2.x - gx * h, p2.x], z: [p.z, p.z + hz * h, p2.z - gz * h, p2.z], side: th > 2.6 ? -2 : th < 0.6 ? 0 : turn > 0 ? -1 : 1, px: [], pz: [], tx: [], tz: [], at: [0], len: 0 };
    for (let k = 0; k <= CUT; k++) { curve(m, k / CUT, p); m.px.push(p.x); m.pz.push(p.z); m.tx.push(p.tx); m.tz.push(p.tz); if (k) m.at.push(m.len += Math.hypot(p.x - m.px[k - 1], p.z - m.pz[k - 1])); }
    m.v = th < 0.15 ? 99 : Math.max(4.5, Math.sqrt(3.4 * m.len / th)); list.push(m); moves.set(key, m); return m;
  }
  // Point u (0 to 1) along a curve: place, direction and how fast it runs there.
  function curve(m, u, out) {
    const a = 1 - u, X = m.x, Z = m.z, b0 = a * a * a, b1 = 3 * a * a * u, b2 = 3 * a * u * u, b3 = u * u * u, c0 = 3 * a * a, c1 = 6 * a * u, c2 = 3 * u * u;
    out.x = b0 * X[0] + b1 * X[1] + b2 * X[2] + b3 * X[3]; out.z = b0 * Z[0] + b1 * Z[1] + b2 * Z[2] + b3 * Z[3];
    const dx = c0 * (X[1] - X[0]) + c1 * (X[2] - X[1]) + c2 * (X[3] - X[2]), dz = c0 * (Z[1] - Z[0]) + c1 * (Z[2] - Z[1]) + c2 * (Z[3] - Z[2]); out.rate = Math.hypot(dx, dz) || 1; out.tx = dx / out.rate; out.tz = dz / out.rate; return out;
  }
  // Where on path b (share of its length) it is last too close to path a, or -1 if they never meet. Long vehicles sweep wider.
  function clash(a, b, wide) {
    const key = (a.id * 4096 + b.id) * 2 + (wide ? 1 : 0); let r = clashes.get(key); if (r !== undefined) return r; r = -1; const near = wide ? 5.4 : 3.7;
    for (let j = CUT; j >= 0 && r < 0; j--) for (let i = 0; i <= CUT; i++) if (Math.hypot(a.px[i] - b.px[j], a.pz[i] - b.pz[j]) < near) { r = b.at[j] / b.len; break; }
    clashes.set(key, r); return r;
  }

  // Would a hauler taking this turn sweep over somebody waiting at one of the other stop lines?
  function tight(m) {
    if (m.tight !== undefined) return m.tight; m.tight = false; const L = TRAFFIC.hauler.half.l + 0.6, W = TRAFFIC.hauler.half.w + 0.6;
    for (const i of World.nodes[m.node].edges) { const o = World.edges[i], d = o.b === m.node ? 1 : -1; if (!o.lanes || (o === m.e && d === m.d)) continue;
      for (let k = 0; k < o.open[d]; k++) for (let b = 0.5; b < 12; b += 1.5) for (const y of [-1, 0, 1]) { lanePos(o, d, k, last(o, d) - b, p, y); for (let j = 0; j <= CUT; j++) { const x = p.x - m.px[j], z = p.z - m.pz[j]; if (Math.abs(x * m.tx[j] + z * m.tz[j]) < L && Math.abs(x * m.tz[j] - z * m.tx[j]) < W) return m.tight = true; } } }
    return false;
  }

  // Roads out of a junction this car could take. Long vehicles avoid hills, and roads that lead nowhere else.
  const exits = (node, e, big) => World.nodes[node].edges.map(i => World.edges[i]).filter(o => o !== e && o.lanes && o.open[o.a === node ? 1 : -1] && !(big && o.cls === 'hill'));
  const trap = (e, d) => e.cls === 'hill' || !exits(ends(e, d), e, true).length;
  const bendTo = (e, d, o, od) => angleTo(yawAt(e, d, true), yawAt(o, od, false));
  // Choose where to go next: mostly straight on, and only what this lane allows if `lane` is given.
  function choose(c, lane) {
    const e = c.edge, node = ends(e, c.d), n = e.open[c.d]; let best = null, bs = -1;
    for (const o of exits(node, e, long(c))) {
      const d = o.a === node ? 1 : -1, bend = bendTo(e, c.d, o, d), side = Math.abs(bend) < 0.6 ? 0 : bend > 0 ? -1 : 1; if (long(c) && trap(o, d)) continue;
      let s = (0.15 + G.rnd()) * (side === 0 ? 1.7 : Math.abs(bend) > 2.2 ? 0.1 : long(c) ? 0.25 : side < 0 ? 0.45 : 0.7); if (lane !== undefined && ((side < 0 && lane > 0) || (side > 0 && lane < n - 1))) s *= 0.001;   // wrong lane: only if there is nothing else
      let busy = 0; for (const t of G.traffic) if (t.edge === o && t.d === d && t.speed < 3) busy++; s /= 1 + busy * 0.4;   // keep out of a road that is already jammed
      if (long(c) && side && tight(move(e, c.d, side < 0 ? 0 : n - 1, o, d, side < 0 ? 0 : o.open[d] - 1))) s *= 0.001;
      if (s > bs) { bs = s; best = { e: o, d, side }; }
    }
    return best || (e.open[-c.d] ? { e, d: -c.d, side: -2 } : null);   // dead end: turn round
  }
  const laneFor = (c, n) => (n.side === -1 ? 0 : n.side === 1 || n.side === -2 ? c.edge.open[c.d] - 1 : -1);
  const across = (c, n) => move(c.edge, c.d, c.lane, n.e, n.d, n.side === -1 ? 0 : n.side ? n.e.open[n.d] - 1 : Math.min(c.lane, n.e.open[n.d] - 1));

  // Comfortable speed at every point of a road, from its bends.
  function easy(e) {
    if (e.easy) return e.easy; const v = e.easy = new Float32Array(e.n);
    for (let i = 0; i < e.n; i++) { const a = Math.max(0, i - 2), b = Math.min(e.n - 1, i + 2), k = Math.abs(angleTo(Math.atan2(e.tx[a], e.tz[a]), Math.atan2(e.tx[b], e.tz[b]))) / ((b - a) * e.step); v[i] = Math.min(60, Math.sqrt(3 / (k + 1e-4))); }
    for (let i = 1; i < e.n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] ** 2 + 3.4 * e.step)); for (let i = e.n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 3.4 * e.step)); return v;
  }

  // ---- arriving ----------------------------------------------------------------------------------------------
  function setPose(c, x, z, yaw) {
    c.pos.set(x, World.ground(x, z), z); c.yaw = yaw; Physics.level(c, 1); Physics.orient(c);
    c.vel.set(Math.sin(yaw) * c.speed, 0, Math.cos(yaw) * c.speed); c.wasX = x; c.wasZ = z;
  }
  function pick(e, d) { const r = G.rnd() * total, id = types.find(t => r <= t[1])[0]; return TRAFFIC[id].half.l > 3 && trap(e, d) ? 'van' : id; }
  function spawn(e, d, lane, s, speed, id = pick(e, d), top = 99) {
    let r = G.rnd(), m = TEMPERS.find(t => (r -= t.share) < 0) || TEMPERS[1]; const c = Physics.make(id, 'traffic', { edge: e, d, lane, s: clamp(s, first(e, d), last(e, d) - 0.5), turn: null, temper: m, off: 0, offV: 0, offT: 0, sway: 1.5, acc: 0, goal: 0, blink: 0, next: null, mv: null, go: false, held: 0, still: 0, calm: G.rnd() * 6 });
    c.pace = m.pace * (0.95 + G.rnd() * 0.1) * (long(c) ? 0.84 : 1); c.pull = m.go * (long(c) ? 0.65 : 1); c.want = e.traffic * c.pace;
    c.paint = G.rnd() * TRAFFIC_PAINTS.length | 0; c.speed = speed === undefined ? Math.min(c.want, top, easy(e)[clamp(Math.round((d > 0 ? s : e.len - s) / e.step), 0, e.n - 1)]) : speed;
    lanePos(e, d, lane, c.s, p); pose(c, p.x, p.z, p.tx * d, p.tz * d); plan(c);
    c.prevPos.copy(c.pos); c.prevQuat.copy(c.quat); G.traffic.push(c); return c;
  }
  const plan = c => { c.next = choose(c); c.mv = null; c.go = false; c.aim = undefined; c.want = c.edge.traffic * c.pace; };

  const clear = (x, z, r) => {
    for (const c of G.traffic) { const q = r + c.half.l; if (Math.abs(c.pos.x - x) < q && Math.abs(c.pos.z - z) < q && Math.hypot(c.pos.x - x, c.pos.z - z) < q) return false; }
    for (const c of G.cars) if (Math.hypot(c.pos.x - x, c.pos.z - z) < r + 28) return false;
    return true;
  };
  // The speed somebody could be doing at this spot without having to stamp on the brakes for the junction or the car in front;
  // -1 if they would be on somebody's bumper, or somebody on theirs.
  function room(e, d, lane, s) {
    let far = last(e, d) - s - 10, v = 0;
    for (const c of G.traffic) { const m = c.turn && c.turn.m; if (m ? m.e2 !== e || m.d2 !== d || m.lane2 !== lane : c.edge !== e || c.d !== d || c.lane !== lane) continue; const g = (m ? first(e, d) : c.s) - s; if (Math.abs(g) < 34 + c.half.l || (g < 0 && -g < c.speed * 3.5 + 20)) return -1; if (g > 0 && g - 20 < far) { far = g - 20; v = c.speed; } }
    return Math.sqrt(v * v + 3.6 * Math.max(0, far));
  }

  // Keep the ring around the focus stocked. `min` lets an event fill the street before the start.
  function stock(min) {
    const f = T.focus; if (!f) return;
    const want = Math.min(T.max, Math.round(34 * T.density)); if (G.traffic.length >= want) return;
    const near = World.edges.filter(e => { if (!e.lanes) return false; const i = e.n >> 1; return Math.hypot(e.x[i] - f.pos.x, e.z[i] - f.pos.z) < T.out + e.len / 2; }); let tries = 14;
    const v = Math.hypot(f.vel.x, f.vel.z), slow = v < 4 && f.yaw !== undefined;   // standing still, the player may look any way
    while (G.traffic.length < want && tries-- > 0 && near.length) {
      const e = near[G.rnd() * near.length | 0], d = G.rnd() < 0.5 ? 1 : -1, lane = G.rnd() * e.open[d] | 0, s = first(e, d) + G.rnd() * (last(e, d) - first(e, d) - 55);
      lanePos(e, d, lane, s, p); const dx = p.x - f.pos.x, dz = p.z - f.pos.z, r = Math.hypot(dx, dz);
      // Ahead of the player is in plain view, so spawn further off there.
      const ahead = slow || (r > 1 && v > 1 && (dx * f.vel.x + dz * f.vel.z) / v / r > 0.12);
      if (!e.open[d] || r < min || r > T.out - 20 || (min >= NEAR && ahead && r < 330)) continue;
      const id = pick(e, d); if (clear(p.x, p.z, 12 + TRAFFIC[id].half.l) ) { const v = min < NEAR ? 99 : room(e, d, lane, s); if (v > 5) spawn(e, d, lane, s, undefined, id, v); }
    }
  }
  // Gridlock: a steady stream down every lane into one junction. Returns the lanes, so an event can also pack them at the start.
  T.feedLanes = node => { const out = []; for (const i of World.nodes[node].edges) { const e = World.edges[i]; if (!e.lanes) continue; const d = e.b === node ? 1 : -1; for (let k = 0; k < e.open[d]; k++) out.push([e, d, k]); } return out; };
  T.pack = node => { for (const [e, d, k] of T.feedLanes(node)) { let id = pick(e, d); for (let s = last(e, d) - 1 - TRAFFIC[id].half.l; s > Math.max(first(e, d), e.len - 125);) { lanePos(e, d, k, s, p); if (clear(p.x, p.z, TRAFFIC[id].half.l + 1.5)) spawn(e, d, k, s, 8, id); const was = TRAFFIC[id].half.l; id = pick(e, d); s -= was + TRAFFIC[id].half.l + 9 + G.rnd() * 6; } } };
  function feed() { for (const [e, d, k] of T.feedLanes(T.feed)) { if (G.rnd() < 0.35 || G.traffic.length > T.max) continue; const s = Math.max(first(e, d), e.len - 150), id = pick(e, d); lanePos(e, d, k, s, p); if (clear(p.x, p.z, 11 + TRAFFIC[id].half.l)) spawn(e, d, k, s, undefined, id); } }
  T.fill = min => { for (let i = 0; i < 12; i++) stock(min); };
  T.reset = () => { G.traffic.length = 0; tick = 0; };
  T.spawn = spawn;

  // ---- looking ahead -----------------------------------------------------------------------------------------
  // The road this car is about to cover, as points with a direction, every few metres. Shared scratch space.
  const N = 64, X = new Float32Array(N), Z = new Float32Array(N), TX = new Float32Array(N), TZ = new Float32Array(N), D = new Float32Array(N); let len = 0;
  function trace(c, look) {
    len = 0; let far = 0; const slide = c.speed * 0.7 + 4;
    const add = (x, z, tx, tz, d) => { if (len >= N) return; const o = c.offT + (c.off - c.offT) * Math.exp(-d / slide); X[len] = x - tz * o; Z[len] = z + tx * o; TX[len] = tx; TZ[len] = tz; D[len++] = d; };
    const road = (e, d, lane, from, to) => { for (let s = from; s <= to && far <= look; s += 4, far += 4) { lanePos(e, d, lane, s, p); add(p.x, p.z, p.tx * d, p.tz * d, far); } };
    const over = (m, u) => { let k = Math.min(CUT, Math.ceil(u * CUT + 0.01)); const start = lerp(m.at[Math.max(0, k - 1)], m.at[k], clamp(u * CUT - k + 1, 0, 1)), base = far; for (; k <= CUT && far <= look; k++) { far = base + m.at[k] - start; add(m.px[k], m.pz[k], m.tx[k], m.tz[k], far); } };
    if (c.turn) { add(0, 0, Math.sin(c.yaw), Math.cos(c.yaw), 0); X[0] = c.pos.x; Z[0] = c.pos.z; over(c.turn.m, c.turn.u); const m = c.turn.m; far += 4; road(m.e2, m.d2, m.lane2, first(m.e2, m.d2) + 4, last(m.e2, m.d2)); }
    else { road(c.edge, c.d, c.lane, c.s, last(c.edge, c.d)); if (c.go && c.mv) { far = last(c.edge, c.d) - c.s; over(c.mv, 0); const m = c.mv; far += 4; road(m.e2, m.d2, m.lane2, first(m.e2, m.d2) + 4, last(m.e2, m.d2)); } }
  }
  // Where car o sits against that road: { d: metres along, lat: metres right of it, w: half its width across it, l: half its length along it, v: speed along it }, or null.
  const spot = { d: 0, lat: 0, w: 0, l: 0, v: 0 };
  function against(o, reach) {
    let bk = -1, bf = 0, bl = 1e9; for (let k = 0; k < len; k++) { const dx = o.pos.x - X[k], dz = o.pos.z - Z[k], f = dx * TX[k] + dz * TZ[k]; if (f > 2.6 && k < len - 1) continue; if (f < -14) { if (k > 0) continue; return null; } const lat = -dx * TZ[k] + dz * TX[k]; if (Math.abs(f) < (k === 0 || k === len - 1 ? 14 : 3) && Math.abs(lat) < Math.abs(bl)) { bk = k; bf = f; bl = lat; } }
    if (bk < 0) return null; const cos = Math.abs(Math.sin(o.yaw) * TX[bk] + Math.cos(o.yaw) * TZ[bk]), sin = Math.sqrt(Math.max(0, 1 - cos * cos)); spot.w = cos * o.half.w + sin * o.half.l; if (Math.abs(bl) > spot.w + reach) return null;
    spot.d = D[bk] + bf; spot.lat = bl; spot.l = cos * o.half.l + sin * o.half.w; spot.v = o.vel.x * TX[bk] + o.vel.z * TZ[bk]; spot.k = bk; return spot;
  }
  // The same for something standing at an angle: slide this car's own box along the road until it touches. Returns the clear distance.
  function reachTo(c, o) {
    const bs = Math.sin(o.yaw), bc = Math.cos(o.yaw), hl = c.half.l + 0.2, hw = c.half.w + 0.3; let free = false;
    for (let k = 0; k < len; k++) {
      const dx = o.pos.x - X[k], dz = o.pos.z - Z[k], as = TX[k], ac = TZ[k], cos = Math.abs(as * bs + ac * bc), sin = Math.abs(as * bc - ac * bs);
      const apart = Math.abs(dx * as + dz * ac) > hl + cos * o.half.l + sin * o.half.w || Math.abs(dx * ac - dz * as) > hw + cos * o.half.w + sin * o.half.l || Math.abs(dx * bs + dz * bc) > o.half.l + cos * hl + sin * hw || Math.abs(dx * bc - dz * bs) > o.half.w + cos * hw + sin * hl;
      if (apart) free = true; else if (free) return Math.max(0, (D[k - 1] + D[k]) / 2 - 0.8); else if (dx * as + dz * ac > c.half.l) return 0;
    }
    return 1e9;
  }
  const dead = o => o.loose || o.wrecked;           // not going anywhere under its own power

  // ---- deciding ----------------------------------------------------------------------------------------------
  // Pull or brake for something `gap` metres ahead moving at `vo`: a time gap plus what it takes to slow down in comfort.
  const keep = (c, gap, vo, s0) => { const v = c.speed, want = s0 + Math.max(0, v * c.temper.gap + v * (v - vo) / (2 * Math.sqrt(c.pull * c.temper.stop))); return c.pull * (1 - (want / Math.max(gap, 0.15)) ** 2); };

  function think(c) {
    const dt = THINK / 120, e = c.edge, v = c.speed, look = 12 + v * 3.2; let free = c.want; c.scare = Math.max(0, (c.scare || 0) - dt); c.calm -= dt; c.toot = (c.toot || 0) - dt;
    const left = c.turn ? 1e3 : last(e, c.d) - c.s, line = left - c.half.l - 0.5;   // to the junction; to the stop line, from the bumper
    if (c.turn) free = Math.min(free, c.turn.m.v); else {
      const w = easy(e), i = clamp((c.d > 0 ? c.s : e.len - c.s) / e.step + c.d * v * 0.4 / e.step, 0, e.n - 1); free = Math.min(free, w[Math.round(i)] * c.pace);
      if (c.next && !c.mv && left < 26 + c.half.l) { const need = laneFor(c, c.next); if (need >= 0 && need !== c.lane) c.next = choose(c, c.lane); if (c.next) c.mv = across(c, c.next); c.aim = undefined; }
      if (c.mv) free = Math.min(free, Math.sqrt(c.mv.v ** 2 + 2 * 1.9 * Math.max(0, left)));
      else if (c.next && c.next.side && left < 130) free = Math.min(free, Math.sqrt(49 + 2 * 1.9 * Math.max(0, left)));
    }
    let a = c.pull * (1 - (v / Math.max(free, 1)) ** 4); if (v > free + 0.5) a = Math.max(a, -c.temper.stop);

    c.shy = (c.shy || 0) - dt; c.stuck = c.go && !c.turn && v < 0.3 ? (c.stuck || 0) + dt : 0;
    // Let in, but somebody waiting at another line is in the way: give the turn up so that they can go, and perhaps pick another road.
    if (c.stuck > 4) { c.go = false; c.shy = 4; const n = line > 0 && choose(c, c.lane); if (n) { c.next = n; c.mv = across(c, n); } }
    if (c.mv && !c.turn && !c.go && c.shy <= 0 && line < 10 + v * 0.6 + v * v / (2 * c.temper.stop)) c.go = enter(c, line);
    else if (c.go && !c.turn && line > v * v / 7 + 1.5 && T.light(ends(e, c.d), e) !== 'green') c.go = false;   // it changed while they were still well short of the line
    trace(c, look);
    if (!c.turn && !c.go && left < look + 12) a = Math.min(a, line < 0.4 ? -8 : keep(c, line + 0.6, 0, 0.7));

    // Everything on the road ahead. Moving things are followed; dead things are steered round.
    let lead = null, gap = 1e9, lv = 0, wrecks = 0; parked.length = 0;
    const see = o => {
      if (o === c) return; const reach = look + 12 + o.half.l; if (Math.abs(o.pos.x - c.pos.x) > reach || Math.abs(o.pos.z - c.pos.z) > reach) return;
      const stuck = dead(o) ? o.vel.x * o.vel.x + o.vel.z * o.vel.z < 9 : o.kind !== 'traffic' && Math.abs(o.speed) < 1.5; if (T.blind && dead(o)) return;
      const q = against(o, stuck ? 9 : c.half.w + 0.35); if (!q) return;
      if (stuck) { if (q.d > -(c.half.l + q.l + 2) && q.d < 60) { const n = parked[wrecks] || (parked[wrecks] = {}); n.o = o; n.lat = q.lat + c.offT + (c.off - c.offT) * Math.exp(-Math.max(0, q.d) / (v * 0.7 + 4)); n.w = q.w; n.d = q.d; n.l = q.l; n.k = q.k; wrecks++; } return; }
      if (q.d <= 0.5) return; const g = q.w > o.half.w + 0.5 ? reachTo(c, o) : q.d - c.half.l - q.l; if (g < gap) { gap = g; lead = o; lv = Math.max(0, q.v); }
    };
    for (const o of G.traffic) see(o); if (!T.blind) for (const o of G.cars) see(o);
    // Somebody ahead who is moving into this lane counts already.
    for (const o of G.traffic) if (o !== c && !o.loose && !o.turn && !c.turn && o.edge === e && o.d === c.d && o.lane === c.lane && o.s > c.s) { const g = o.s - c.s - c.half.l - o.half.l; if (g < gap) { gap = g; lead = o; lv = o.speed; } }
    let side = 0;
    if (wrecks) { const r = around(c, wrecks); side = r.off; free = Math.min(free, r.v); if (r.gap < gap) { gap = r.gap; lv = 0; lead = r.o; } if (v > free) a = Math.min(a, -c.temper.stop * Math.min(1, (v - free) / 2)); a = Math.min(a, c.pull * (1 - (v / Math.max(free, 1)) ** 4)); }
    c.passing = !!side; if (c.scare <= 0) { c.offT = side; c.sway = side || Math.abs(c.off) < 1 ? 1.8 : 1.5; }
    if (lead) a = Math.min(a, keep(c, gap, lv, 1.8));

    if (!T.blind) a = Math.min(a, fright(c));
    if (!c.turn) lanes(c, left, lead, gap, lv, wrecks); else if (c.scare <= 0) c.blink = c.turn.m.side < 0 ? -1 : c.turn.m.side;
    // Leaning on the horn at somebody parked in the way.
    if (lead && lead.kind !== 'traffic' && !dead(lead) && v < 1 && c.still > 3 && c.toot <= 0) { c.toot = 5 + G.rnd() * 6; bus.emit('horn', { car: c }); }
    // From rest it takes a moment to notice that the way is clear, which is what makes a queue pull away one by one.
    if (v < 0.3 && a > 0.3) { c.held += dt; if (c.held < c.temper.wait) a = 0; } else if (v < 0.3) c.held = 0;
    c.goal = clamp(a, -10, c.pull);   // harder than anybody brakes in fright, so the car behind always has a little in hand
  }
  const parked = [], bypass = { off: 0, v: 99, gap: 1e9, o: null };

  // Find a line past everything that is not moving. Off the crown of the road only when nobody is coming.
  function around(c, n) {
    const own = c.turn ? null : mid(c.edge, c.lane), near = 1.05, r = bypass; r.off = 0; r.v = 99; r.gap = 1e9; r.o = null;
    const fits = off => { for (let k = 0; k < n; k++) if (Math.abs(parked[k].lat - off) < parked[k].w + c.half.w + 0.45) return false; return true; };
    if (fits(0)) { for (let k = 0; k < n; k++) if (Math.abs(parked[k].lat) < parked[k].w + c.half.w + 2 && parked[k].d < 26) r.v = Math.min(r.v, 9 * c.pace); return r; }
    let best = null, bs = 1e9; const block = parked.slice(0, n).filter(s => Math.abs(s.lat) < s.w + c.half.w + 0.45).sort((a, b) => a.d - b.d)[0];
    for (let k = 0; k < n; k++) for (const s of [1, -1]) {
      const off = parked[k].lat + s * (parked[k].w + c.half.w + near), cost = Math.abs(off) + Math.abs(off - c.offT) * 0.5 + (off < 0 ? 0.6 : 0); if (cost >= bs || Math.abs(off) > 11 || !fits(off)) continue;
      let ok = true; for (let j = 0; j < n && ok; j++) { const q = parked[j], x = X[q.k] - TZ[q.k] * off, z = Z[q.k] + TX[q.k] * off; ok = World.sdf(x, z) < -(c.half.w + 0.25) && !World.rampH(x, z); }
      if (ok && own !== null && own + off - c.half.w < 0) ok = !oncoming(c, own + off, c.still > 9 ? 40 : 95);
      if (ok && own !== null && Math.abs(off - c.off) > 0.8) ok = !taken(c, own + off);
      if (ok) { bs = cost; best = off; }
    }
    r.v = 7.5 * c.pace;
    if (best === null) { r.off = c.offT; r.gap = Math.max(0.2, block.d - block.l - c.half.l); r.o = block.o; r.v = 99; return r; }
    // Enough road to swing out in, or stop short and creep.
    r.off = best; const need = Math.abs(best - c.off), run = block.d - block.l - c.half.l; if (need > 0.5 && run < need * 1.7) { r.v = Math.min(r.v, 2.6); if (run < 0.8 && need > 1) { r.gap = Math.max(0.2, run); r.o = block.o; r.v = 1.6; if (c.still > 2.5) r.gap = 1e9; } } return r;
  }
  // Somebody going the same way who is level with this car, or about to be, on the line it wants to swing out to.
  const taken = (c, y) => G.traffic.some(o => { if (o === c || o.loose || o.turn || o.edge !== c.edge || o.d !== c.d || Math.abs(mid(o.edge, o.lane) + o.off - y) > c.half.w + o.half.w + 0.4) return false; const ds = o.s - c.s, gap = Math.abs(ds) - c.half.l - o.half.l; return gap < (ds > 0 ? 1 : 1.5 + o.speed * 0.4 + Math.max(0, o.speed - c.speed) * 1.5); });
  function oncoming(c, lat, far) {
    const s = Math.sin(c.yaw), k = Math.cos(c.yaw), test = o => { if (o === c || dead(o)) return false; const dx = o.pos.x - c.pos.x, dz = o.pos.z - c.pos.z, f = dx * s + dz * k, r = -dx * k + dz * s; return f > 2 && f < far + Math.max(0, -(o.vel.x * s + o.vel.z * k)) * 2 && o.vel.x * s + o.vel.z * k < -0.5 && Math.abs(r - (lat - mid(c.edge, c.lane) - c.off)) < c.half.w + o.half.w + 1.2; };
    return G.traffic.some(test) || G.cars.some(test);
  }

  const urge = (a, b) => !(a.shy > 0) && a.still > 12 && a.still > b.still + 3;   // a has waited so much longer than b that b lets them go first
  // May this car go into the junction now?
  function enter(c, line) {
    const m = c.mv, node = m.node, light = T.light(node, c.edge), v = c.speed; if (line < -2) return true;
    if (light === 'red') return false;
    const halts = v * v / (2 * 4.2); if (light === 'amber' && line > halts && !((m.side < 0 || c.still > 12) && line < 2.5)) return false;   // too late to stop, or already waiting to turn across, or out of patience
    let need = c.half.l * 2 + 2.5, tail = null;
    for (const o of G.traffic) {
      if (o === c || o.loose) continue; if (!o.turn && !o.go && o.edge === c.edge && o.d === c.d && o.lane === c.lane && o.s > c.s) return false;   // not before the car in front
      if (!o.turn && o.edge === m.e2 && o.d === m.d2 && o.lane === m.lane2 && (!tail || o.s < tail.s)) tail = o;
      const om = o.turn ? o.turn.m : o.mv; if (!om || om.node !== node) continue;
      if (o.turn || o.go) {
        if (om.e2 === m.e2 && om.d2 === m.d2 && om.lane2 === m.lane2) need += o.half.l * 2 + 2.5;
        if (om.e === m.e && om.lane === m.lane) continue;                       // the car in front, simply followed
        const f = clash(m, om, long(c) || long(o)); if (f >= 0 && (o.turn ? o.turn.u - (o.half.l + 1) / om.len : -1) < f) return false;
      } else if (urge(o, c) && T.light(node, o.edge) !== 'red' && clash(m, om, long(c) || long(o)) >= 0 && last(o.edge, o.d) - o.s < o.half.l + 3) return false;   // they have waited long enough: let them out
      else if (m.side < 0 && om.side >= 0 && om.e !== m.e && !T.blind && !(o.speed < 1 && urge(c, o))) {      // turning across: give way to whoever is coming
        const ol = last(o.edge, o.d) - o.s; if (T.light(node, o.edge) !== 'red' && ol < o.half.l + 6 + o.speed * 3.8 && !(light === 'amber' && o.speed < 2) && clash(m, om, long(c) || long(o)) >= 0) return false;
      }
    }
    if (tail && tail.speed < 4 && tail.s - tail.half.l - first(m.e2, m.d2) < need) return false;   // no room on the far side: do not block the junction
    if (!T.blind) for (const r of G.cars) {   // a racer about to come through
      const n = World.nodes[node], vv = r.vel.x * r.vel.x + r.vel.z * r.vel.z; if (vv < 200 || r.loose) continue;
      const dx = n.x - r.pos.x, dz = n.z - r.pos.z, t = (dx * r.vel.x + dz * r.vel.z) / vv; if (t > -0.2 && t < 3 && Math.hypot(dx - r.vel.x * t, dz - r.vel.z * t) < 15 && Math.cos(angleTo(c.yaw, Math.atan2(r.vel.x, r.vel.z))) < 0.75) return line < halts * 0.7;
    }
    return true;
  }

  // A racer coming fast. Returns how hard to brake, and sets an edge to drift to.
  function fright(c) {
    let a = 99; const s = Math.sin(c.yaw), k = Math.cos(c.yaw), v = c.speed;
    if (c.scare > 0) return c.jolt;
    for (const r of G.cars) {
      if (r.loose) continue; const dx = r.pos.x - c.pos.x, dz = r.pos.z - c.pos.z; if (dx * dx + dz * dz > 170 * 170) continue;
      const f = dx * s + dz * k, side = -dx * k + dz * s, rf = r.vel.x * s + r.vel.z * k, rs = -r.vel.x * k + r.vel.z * s, fast = Math.hypot(r.vel.x, r.vel.z); if (fast < 14) continue;
      let kind = null;
      if (f > 0 && rf < -8) { const t = (f - c.half.l - r.half.l) / (v - rf); if (t < 2.3 - c.temper.wait * 0.7 && Math.abs(side + rs * t) < c.half.w + r.half.w + 1.6) kind = 'front'; }
      else if (f < 0 && rf - v > 9) { const t = (-f - c.half.l - r.half.l) / (rf - v); if (t < 1.9 - c.temper.wait * 0.5 && Math.abs(side + rs * t * 0.5) < c.half.w + r.half.w + 1.4) kind = 'back'; }
      else if (f > 0 && Math.abs(rs) > 9) { const t = -side / rs; if (t > 0 && t < 1.7) { const at = f + rf * t - v * t; if (at > -3 && at < 9 + v * 0.5) kind = 'cross'; } }
      if (!kind || (c.calm > 0 && c.spook === r)) continue;
      c.spook = r; c.calm = 2.5; c.scare = 0.9 + G.rnd() * 0.7; const freeze = G.rnd() < c.temper.freeze, edge = c.turn ? 0 : c.edge.half + 0.4 - c.half.w - mid(c.edge, c.lane);
      // Give the racer room on the side they are already on; with nothing in it, make for the kerb. Never across their nose.
      const stay = c.passing || Math.abs(c.off) < 1 ? c.off : 0; let to = stay;   // half way into the next lane is no place to freeze
      if (!freeze && !c.turn && kind !== 'cross') { const away = kind === 'back' && side > 0.6 ? -1 : 1; const next = c.lane + away; to = clamp(c.off + away * (kind === 'front' ? 1.9 : 1.1), -0.6, next < c.edge.open[c.d] ? 0.6 : Math.min(edge, 1.9)); if (beside(c, away)) to = stay; }
      c.offT = to; c.sway = 3.2; c.jolt = kind === 'back' ? (freeze ? 99 : -1.2) : freeze ? -8.5 : -6.5;   // from behind, braking hard would only make it worse
      if (kind !== 'back' || G.rnd() < 0.25) if (c.toot <= 0) { c.toot = 4 + G.rnd() * 4; bus.emit('horn', { car: c }); }
      if (!c.turn && c.aim !== undefined) { c.aim = undefined; c.blink = 0; } a = Math.min(a, c.jolt);
    }
    return a;
  }
  // Somebody level with this car in the next lane on that side.
  const beside = (c, dir) => { for (const o of G.traffic) if (o !== c && !o.loose && !o.turn && o.edge === c.edge && o.d === c.d && o.lane === c.lane + dir && Math.abs(o.s - c.s) < c.half.l + o.half.l + 3) return true; return false; };

  // Could this car move into lane k without anybody having to brake for it?
  function safe(c, k) {
    const e = c.edge, v = c.speed, y = mid(e, k), s = Math.sin(c.yaw), q = Math.cos(c.yaw);
    for (const o of G.traffic) {
      if (o === c) continue; let ds, vo;
      if (o.loose) { const dx = o.pos.x - c.pos.x, dz = o.pos.z - c.pos.z; ds = dx * s + dz * q; if (Math.abs(ds) > 70 || Math.abs(-dx * q + dz * s - (y - mid(e, c.lane) - c.off)) > o.half.l + c.half.w) continue; if (ds > -6) return false; continue; }
      if (o.turn ? o.turn.m.e2 !== e || o.turn.m.d2 !== c.d || o.turn.m.lane2 !== k : o.edge !== e || o.d !== c.d || (o.lane !== k && o.aim !== k && Math.abs(mid(e, o.lane) + o.off - y) > c.half.w + o.half.w + 0.5)) continue;
      ds = (o.turn ? first(e, c.d) - (1 - o.turn.u) * o.turn.m.len : o.s) - c.s; vo = o.speed; const gap = Math.abs(ds) - c.half.l - o.half.l;
      if (ds > 0 ? gap < 4.5 + v * 0.45 + Math.max(0, v - vo) * 1.6 : gap < 4.5 + vo * 0.4 + Math.max(0, vo - v) * 2.2) return false;
    }
    for (const r of G.cars) { const dx = r.pos.x - c.pos.x, dz = r.pos.z - c.pos.z, f = dx * s + dz * q, side = -dx * q + dz * s - (y - mid(e, c.lane) - c.off), close = r.vel.x * s + r.vel.z * q - v; if (Math.abs(side) > 5) continue; if (Math.abs(f) < 14 || (f < 0 && close > 3 && -f / close < 3.2) || (f > 0 && close < -3 && f / -close < 4)) return false; }
    return true;
  }

  // Changing lane: for the turn coming up, to get past somebody slow, or to go back to the side they prefer. Signal first, then look again, then go.
  function lanes(c, left, lead, gap, lv, wrecks) {
    const e = c.edge, n = e.open[c.d], v = c.speed, dt = THINK / 120, need = c.next && !c.mv ? laneFor(c, c.next) : -1, must = need >= 0 && need !== c.lane && left < 230;
    if (c.aim !== undefined) {
      c.sig -= dt; const dir = Math.sign(c.aim - c.lane); c.blink = dir; if (c.sig > 0) return;
      if (left > c.half.l + 20 + v * 2.4 && c.s > first(e, c.d) + c.half.l && v > 4 && !c.passing && c.scare <= 0 && safe(c, c.aim)) { c.off += (c.lane - c.aim) * e.laneW; c.lane = c.aim; c.from = null; c.offT = 0; c.sway = 1.5; c.aim = undefined; c.calmL = 5 + G.rnd() * 6; c.changed = (c.changed || 0) + 1; c.moving = dir; }
      else if (c.sig < -4) { c.aim = undefined; c.calmL = 1.5; } else if (must) c.want = e.traffic * c.pace * 0.75;   // ease off and look for a space
      return;
    }
    c.want = e.traffic * c.pace; if (c.moving) { c.blink = c.moving; if (Math.abs(c.off) < 0.7) c.moving = 0; else return; }
    c.blink = c.mv ? Math.max(-1, c.mv.side) : c.next && c.next.side && left < 62 && !must ? Math.max(-1, c.next.side) : 0;
    c.calmL = (c.calmL === undefined ? 2 + G.rnd() * 5 : c.calmL) - dt; if (n < 2 || c.mv || v < 3 || c.passing || c.scare > 0 || left < c.half.l + 40) return;
    let to;
    if (must) to = c.lane + Math.sign(need - c.lane);
    else if (c.calmL <= 0 && left > 110) {
      const queue = left < 170 && lead && lv < 3;
      if (((lead && lead.kind === 'traffic' && !queue && lv < c.want - 2.2 && gap < 14 + v * 1.8) || (wrecks && !T.blind)) && !(need === c.lane && left < 260)) to = safe(c, c.lane - 1) && c.lane > 0 ? c.lane - 1 : c.lane + 1;
      else if (need < 0) { const home = c.temper.pace > 1.1 ? 0 : c.temper.pace < 0.9 || long(c) ? n - 1 : c.id % n; if (home !== c.lane && G.rnd() < dt / 9) to = c.lane + Math.sign(home - c.lane); }
    }
    if (to === undefined || to < 0 || to >= n || !safe(c, to)) return; c.aim = to; c.sig = 0.8 + c.temper.wait * 0.8; c.blink = Math.sign(to - c.lane);
  }

  // ---- moving ------------------------------------------------------------------------------------------------
  function follow(c, dt) {
    // A racer brushing past may have pushed this car: carry on from where it is now.
    const dx = c.pos.x - c.wasX, dz = c.pos.z - c.wasZ;
    if (dx || dz) { const s = Math.sin(c.yaw), k = Math.cos(c.yaw), f = dx * s + dz * k; c.off += -dx * k + dz * s; if (c.turn) c.turn.u = clamp(c.turn.u + f / c.turn.m.len, 0, 1); else c.s = Math.max(5, c.s + f); }
    c.acc = approach(c.acc, c.goal, (c.goal < -5 ? 60 : c.goal < c.acc ? 16 : 7) * dt); c.speed = Math.max(0, c.speed + c.acc * dt); if (c.speed === 0 && c.acc < 0) c.acc = 0;
    c.brake = c.acc < -0.7 || (c.speed < 0.2 && c.goal <= 0.3) ? 1 : 0; c.still = c.speed < 0.3 ? c.still + dt : 0;
    const max = c.speed * 0.25; c.offV = clamp(c.offV + clamp(c.sway * c.sway * (c.offT - c.off) - 2 * c.sway * c.offV, -8, 8) * dt, -max, max); c.off += c.offV * dt;
    let step = c.speed * dt, m = c.turn && c.turn.m;
    if (!m) {
      const end = last(c.edge, c.d); c.s += step;
      if (c.s >= end) {
        if (!c.next && !c.mv) return false; if (!c.mv) c.mv = across(c, c.next);
        if (!c.go) { c.s = end; c.speed = Math.min(c.speed, 1); } else { step = c.s - end; m = c.mv; c.turn = { m, u: 0 }; c.mv = null; c.go = false; }
      }
    }
    if (m) {
      const t = c.turn; curve(m, t.u, p); t.u += step / p.rate; if (t.u >= 1) { const over = (t.u - 1) * p.rate; c.edge = m.e2; c.d = m.d2; c.lane = m.lane2; c.s = first(m.e2, m.d2) + over; c.from = m; c.turn = null; c.moving = 0; plan(c); } else { curve(m, t.u, p); pose(c, p.x, p.z, p.tx, p.tz); return true; }
    }
    lanePos(c.edge, c.d, c.lane, c.s, p); pose(c, p.x, p.z, p.tx * c.d, p.tz * c.d); return true;
  }
  // The middle of the lane `by` metres ahead of (or behind) a car, through the junction it is in, about to enter or just left.
  function along(c, by, out) {
    let m = c.turn ? c.turn.m : null, a;
    if (m) { const k = Math.min(CUT - 1, Math.floor(c.turn.u * CUT)); a = lerp(m.at[k], m.at[k + 1], c.turn.u * CUT - k) + by; }
    else if (c.mv && c.s + by > last(c.edge, c.d)) { m = c.mv; a = c.s + by - last(c.edge, c.d); }
    else if (c.from && c.s + by < first(c.edge, c.d)) { m = c.from; a = m.len + c.s + by - first(c.edge, c.d); }
    else return lanePos(c.edge, c.d, c.lane, c.s + by, out);
    if (a <= 0) return lanePos(m.e, m.d, m.lane, last(m.e, m.d) + a, out); if (a >= m.len) return lanePos(m.e2, m.d2, m.lane2, first(m.e2, m.d2) + a - m.len, out);
    let k = 1; while (m.at[k] < a) k++; return curve(m, (k - 1 + (a - m.at[k - 1]) / (m.at[k] - m.at[k - 1])) / CUT, out);
  }
  function pose(c, x, z, tx, tz) {
    if (long(c)) {   // a long vehicle keeps both ends in the lane, so its tail does not swing out over the next one
      const l = c.half.l * 0.85; along(c, l, p); along(c, -l, p2); const dx = p.x - p2.x, dz = p.z - p2.z, h = Math.hypot(dx, dz); tx = dx / h; tz = dz / h; x = x * 0.25 + (p.x + p2.x) * 0.375; z = z * 0.25 + (p.z + p2.z) * 0.375;
    }
    setPose(c, x - tz * c.off, z + tx * c.off, Math.atan2(tx, tz) - Math.atan2(c.offV, Math.max(c.speed, 4)));
  }

  T.step = dt => {
    tick++; const f = T.focus, cars = G.traffic;
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i]; let ok = true;
      if (!c.loose) { if ((tick + c.id) % THINK === 0) think(c); ok = follow(c, dt); c.spin += c.speed / 0.34 * dt; }
      else { c.looseT = (c.looseT || 0) + dt; c.blink = 0; }
      if (ok && f && (tick + c.id) % 30 === 0) {
        const dx = c.pos.x - f.pos.x, dz = c.pos.z - f.pos.z, r = Math.hypot(dx, dz), behind = dx * f.vel.x + dz * f.vel.z < 0;
        if (r > OUT || (c.loose && (r > 220 || (r > 70 && behind && c.looseT > 5)))) ok = false;
      }
      if (!ok) { cars.splice(i, 1); bus.emit('gone', { car: c }); }
    }
    if (tick % 12 === 0) stock(T.near || NEAR); if (T.feed && tick % 100 === 0) feed();
  };
  return T;
})();
