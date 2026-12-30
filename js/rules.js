'use strict';
// The rules of the game: who gets wrecked and who gets the credit, nerve and Surge, respawns, slow motion, and the events.
// Steps with the simulation (`step`) and once per real frame for the slow-motion clock (`frame`).

const Rules = (() => {
  const R = { slow: null };
  const T = TUNE, pl = () => G.player, tmp = new THREE.Vector3();
  const racer = c => c.kind !== 'traffic';
  const racing = () => G.state === 'event' && G.event && (G.event.type === 'circuit' || G.event.type === 'race');   // the only place scraps move money
  let risks = {}, burn = null, routeT = 0, lastPlace = 0;

  // ---- nerve -------------------------------------------------------------------------------------------------
  function gain(c, n) { if (!c.wrecked) c.nerve = clamp(c.nerve + n * c.spec.earn, 0, c.nerveMax); }
  function risk(kind, amount) {
    const p = pl(); gain(p, amount); if (burn) burn.risks++;
    bus.emit('risk', { kind, amount });
  }
  // Risks that last (sliding, wrong way, air, draft) pay every step and report themselves twice a second.
  function lasting(kind, on, dt) {
    const r = risks[kind] || (risks[kind] = { t: 0, sum: 0 });
    if (on) { r.t += dt; const n = T.earn[kind] * dt; r.sum += n; gain(pl(), n); if (r.t > 0.5) { if (burn) burn.risks++; bus.emit('risk', { kind, amount: r.sum }); r.t = 0; r.sum = 0; } }
    else { if (r.sum > 2) bus.emit('risk', { kind, amount: r.sum }); r.t = 0; r.sum = 0; }
  }

  function surge(c, dt) {
    const want = c.ctl.surge && c.nerve > 0 && !c.loose && G.state !== 'countdown';
    if (want && !c.surging && (c.nerve > 4)) {
      c.surging = true; bus.emit('surge', { car: c, on: true });
      if (c === pl()) burn = c.nerve >= c.nerveMax - 1 ? { risks: 0 } : null;
    } else if (!want && c.surging) { c.surging = false; bus.emit('surge', { car: c, on: false }); if (c === pl()) burn = null; }
    if (!c.surging) return;
    c.nerve -= T.surge.burn * dt;
    if (c.nerve <= 0) {
      c.nerve = 0;
      // Rekindle: a full bar burnt in one go while taking risks comes partly back.
      if (c === pl() && burn && burn.risks >= T.secondWind.minRisks) { c.nerve = c.nerveMax * T.secondWind.refill; c.winds = (c.winds || 0) + 1; burn.risks = 0; bus.emit('secondwind', { count: c.winds }); }
      else { c.surging = false; bus.emit('surge', { car: c, on: false }); if (c === pl()) burn = null; }
    }
  }

  // ---- wrecks ------------------------------------------------------------------------------------------------
  const LABEL = { wall: 'Walled', traffic: 'Into traffic', shunt: 'Shunted', rival: 'Stacked', water: 'Dropped in the drink', land: 'Bad landing', toss: 'Traffic toss', side: 'Broadside', last: 'Last word', blast: 'Blown away' };

  R.wreck = (c, how, by, dirv, speed = 20) => {
    if (c.wrecked || (c.ghost > 0 && how !== 'water')) return false;
    if (!by && c.lastHit && G.time - c.lastHit.t < T.credit && c.lastHit.by !== c) by = c.lastHit.by;
    const v = Math.hypot(c.vel.x, c.vel.z), k = clamp(speed / 30, 0.35, 1.5), rn = () => G.rnd() * 2 - 1;
    if (c.surging) { c.surging = false; bus.emit('surge', { car: c, on: false }); } if (c === pl()) burn = null;
    if (!c.loose) {
      // Send it tumbling: over its nose or side, away from what it hit, and up.
      const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), heavy = 1300 / Math.max(900, c.spec.mass);
      Physics.loosen(c, tmp.set(fz * (2.5 + 3 * k) * heavy + rn() * 1.5, rn() * 4.5 * k, -fx * (2.5 + 3 * k) * heavy + rn() * 1.5 * k));
      const roll = rn() * 5 * k; c.w.x += fx * roll; c.w.z += fz * roll;
      if (how !== 'water') c.vel.y = Math.max(c.vel.y, 2 + 5.5 * k * Math.min(1, heavy + 0.3)); c.vel.x *= 0.86; c.vel.z *= 0.86; c.pos.y += 0.05;
    }
    c.wrecked = true; c.wreckT = 0; c.damage = 1; c.how = how; c.wreckSpeed = v; c.wreckBy = by || null;
    if (racer(c)) c.nerveMax = Math.max(T.nerve.base, c.nerveMax - T.nerve.segment); c.nerve = Math.min(c.nerve, c.nerveMax) * (c === pl() ? 0.5 : 1);
    bus.emit('wreck', { car: c, by: by || null, how, pos: c.pos });
    if (by && by !== c && racer(by) && racer(c)) {
      by.nerveMax = Math.min(T.nerve.max, by.nerveMax + T.nerve.segment); by.nerve = by.nerveMax; by.count = (by.count || 0) + 1;
      const label = LABEL[by.wrecked ? 'last' : how] || 'Scrapped';
      bus.emit('scrap', { by, victim: c, label, count: by.count });
      if (racing() && (by === pl() || c === pl())) {
        const d = ECONOMY.down, e = G.event;
        if (by === pl()) { e.earned = (e.earned || 0) + d.pay; Career.score(d.points); Career.add(d.pay, 'scrap'); } else { e.lost = (e.lost || 0) + d.cost; Career.add(-d.cost, 'taken'); }
      }
      if (by === pl()) { if (!by.wrecked) R.slow = { t: 0, len: 0.5, to: T.slow.scrap, kind: 'scrap' }; if (G.event) { G.event.count++; if (G.event.type === 'tally') G.event.left += G.event.def.bonus; } }
    }
    if (c === pl()) R.slow = { t: 0, len: T.wreckTime, to: T.slow.player, kind: 'player' };
    return true;
  };

  // How close to going a car is: shaken rivals crash easily, worn ones sooner; the player gets a little grace.
  const weak = c => c.kind === 'player' ? 1.12 - c.damage * 0.2 : (c.shaken > 0 ? T.wreck.shaken : 1) * (1 - c.damage * T.wreck.worn);

  Physics.onWall = (c, n, v) => {
    if (v < 2.5) return;
    if (c.hitCd <= 0 || v > 12) { c.hitCd = 0.15; bus.emit('impact', { car: c, other: null, kind: 'wall', pos: c.pos, dir: tmp.set(-n.x, 0, -n.z), speed: v }); }
    c.damage = Math.min(0.95, c.damage + v * 0.004 / c.spec.tough);
    if (v > T.wreck.wall * Math.sqrt(c.spec.tough) * weak(c)) R.wreck(c, 'wall', null, n, v);
  };
  Physics.onLand = (c, v, air) => {
    if (v > 7) bus.emit('impact', { car: c, other: null, kind: 'ground', pos: c.pos, dir: tmp.set(0, 1, 0), speed: v * 0.6 });
    if (v > T.wreck.land) R.wreck(c, 'land', null, null, v);
  };
  Physics.onWater = c => { if (!c.wet) { c.wet = true; c.wetT = 0; bus.emit('splash', { car: c, pos: c.pos }); } if (racer(c)) R.wreck(c, 'water', null, null, 10); };

  // Knock an ordinary car loose. It remembers who sent it.
  function knock(t, by) {
    if (t.loose) { if (by) t.by = by; return; }
    const s = 2 + G.rnd() * 2; Physics.loosen(t, tmp.set((G.rnd() - 0.5) * s, (G.rnd() - 0.5) * s * 1.6, (G.rnd() - 0.5) * s)); t.vel.y += 1.5 + G.rnd() * 2; t.pos.y += 0.05; t.by = by || t.by; t.wrecked = true; t.damage = 0.6; t.looseT = 0;
    const e = G.event;
    if (e && e.type === 'pileup' && G.state === 'event') { e.hits++; e.mult = 1 + Math.floor(e.hits / 3) * 0.5; e.armed = Math.min(1, e.armed + 0.2); pay(t.spec.mass * 9, t); }
  }
  // A loaded tanker goes up a moment after a hard knock. What it reaches flies, racers wreck, and other tankers follow.
  const light = (t, by) => { if (t.fuse === undefined) t.fuse = 0.45 + G.rnd() * 0.9; t.by = by || t.by; };
  function push(o, reach, force, by) {
    for (const t of G.traffic) {
      if (t === o) continue; const dx = t.pos.x - o.pos.x, dz = t.pos.z - o.pos.z, r = Math.hypot(dx, dz); if (r > reach) continue; const k = (1 - r / reach) * Math.min(1.4, 1700 / t.spec.mass) * force + 2;
      knock(t, by); t.rest = 0; t.vel.x += dx / (r || 1) * k; t.vel.z += dz / (r || 1) * k; t.vel.y += k * 0.6; t.w.x += dz / (r || 1) * k * 0.3; t.w.z -= dx / (r || 1) * k * 0.3; if (G.event && G.event.type === 'pileup') pay(2500, t); if (t.spec.fuel) light(t, by);
    }
  }
  function explode(t) {
    const by = t.by; t.fuse = 1e9; t.spent = true; t.rest = 0; t.vel.y += 6; push(t, 27, 24, by); if (G.event && G.event.type === 'pileup') pay(180000, t);
    for (const c of G.cars) { const dx = c.pos.x - t.pos.x, dz = c.pos.z - t.pos.z, r = Math.hypot(dx, dz); if (r < 15 && R.wreck(c, 'blast', by && by !== c ? by : null, null, 36)) { c.vel.x += dx / (r || 1) * 14; c.vel.z += dz / (r || 1) * 14; c.vel.y += 6; } }
    bus.emit('blast', { car: t, pos: t.pos, size: 2 }); if (!R.slow) R.slow = { t: 0, len: 0.9, to: 0.35, kind: 'blast' };
  }
  const pay = (n, t) => { const e = G.event; if (e.result) return; const v = Math.round(n * e.mult / 100) * 100; e.score += v; bus.emit('damage', { amount: v, car: t }); };

  // Two cars touch. n points from a to b. Returns how much of the plain push to apply.
  Physics.onContact = (a, b, nx, nz, closing, pt) => {
    const loud = closing > 2.5 && (a.hitCd <= 0 || b.hitCd <= 0 || closing > 14), ta = !racer(a), tb = !racer(b);
    if (loud) {
      a.hitCd = b.hitCd = 0.15; const lead = ta ? b : a, o = lead === a ? b : a, s = lead === a ? -1 : 1;
      bus.emit('impact', { car: lead, other: o, kind: ta || tb ? 'traffic' : 'car', pos: pt, dir: tmp.set(nx * s, 0, nz * s), speed: closing });
    }
    if (closing > 9) { const by = ta ? (tb ? a.by || b.by : b) : a; if (a.spec.fuel) light(a, by); if (b.spec.fuel) light(b, by); }
    if (ta && tb) { if (closing > 3) { const by = a.by || b.by; if (!a.loose) knock(a, by); if (!b.loose) knock(b, by); } const e = G.event; if (e && e.type === 'pileup' && closing > 6) pay(closing * 90, a); return 1; }

    if (ta || tb) {   // a racer and an ordinary car
      const r = ta ? b : a, t = ta ? a : b, along = Math.cos(angleTo(r.yaw, t.yaw)), mr = r.spec.mass, was = t.loose;
      if (r.wrecked) { if (closing > 2) knock(t, r === pl() ? r : r.by); return 1; }
      const by = t.by && t.by !== r ? t.by : null, hard = closing * Math.min(1.5, Math.sqrt(t.spec.mass / mr)) * (was ? 0.62 : along > 0.5 ? 0.6 : 1), limit = T.wreck.traffic * Math.sqrt(r.spec.tough) * (r.shaken > 0 && r.kind === 'rival' ? T.wreck.shaken : 1) * (r.kind === 'player' ? 1.12 : 1);
      if (closing > 3.5) knock(t, r); else if (!was) { t.speed = Math.max(0, t.speed - 2); return 0.6; }
      if (hard > limit && r.ghost <= 0) { r.vel.x *= 0.55; r.vel.z *= 0.55; R.wreck(r, by && was ? 'toss' : 'traffic', by && was ? by : null, null, closing); return 1; }
      r.damage = Math.min(0.95, r.damage + closing * 0.006 / r.spec.tough);
      if (r === pl() && closing > 6) { r.noShave = G.time; }
      // Shoving something aside costs speed, but does not stop you dead.
      // Only when r is the one driving into it, and only up to r's own speed: otherwise the two push each other ever faster.
      const into = (r.vel.x * nx + r.vel.z * nz) * (r === a ? 1 : -1), v2 = r.vel.x * r.vel.x + r.vel.z * r.vel.z;
      if (into > 0 && t.vel.x * r.vel.x + t.vel.z * r.vel.z < v2) { t.vel.x += r.vel.x * 0.35; t.vel.z += r.vel.z * 0.35; t.vel.y += closing * 0.12; }
      return 0.55;
    }

    // Racer against racer.
    if (a.wrecked && b.wrecked) return 1;
    if (a.wrecked || b.wrecked) {   // running into, or being hit by, a wreck
      const w = a.wrecked ? a : b, o = w === a ? b : a; if (o.ghost > 0) return 0.3;
      if (closing > 13 * Math.sqrt(o.spec.tough)) R.wreck(o, 'rival', w === pl() || w.nudged ? w : w.wreckBy === o ? null : w.wreckBy, null, closing);
      return 0.8;
    }
    const pa = a.vel.x * nx + a.vel.z * nz, pb = -(b.vel.x * nx + b.vel.z * nz), hitter = pa >= pb ? a : b, vic = hitter === a ? b : a, s = hitter === a ? 1 : -1;
    const force = closing * hitter.spec.shunt * Math.sqrt(hitter.spec.mass / vic.spec.mass), side = Math.abs(Math.sin(angleTo(hitter.yaw, vic.yaw))) > 0.6;
    a.lastHit = { by: b, t: G.time }; b.lastHit = { by: a, t: G.time };
    if (force < 1.6) return 1;
    const soft = vic === pl() ? 0.55 : 1, shove = Math.min(13, 2.5 + force * 0.75) * soft;
    vic.vel.x += nx * s * shove; vic.vel.z += nz * s * shove; vic.shaken = Math.max(vic.shaken, Math.min(2.6, 0.9 + force * 0.1) * (vic === pl() ? 0.35 : 1));
    vic.damage = Math.min(0.95, vic.damage + force * (vic === pl() ? 0.012 : 0.03) / vic.spec.tough);
    if (hitter === pl()) { if (!hitter.shuntT || G.time - hitter.shuntT > 0.8) { hitter.shuntT = G.time; risk('shunt', T.earn.shunt); } }
    if (force > T.wreck.car * Math.sqrt(vic.spec.tough) * (vic === pl() ? 1.3 : 1 - vic.damage * T.wreck.worn)) R.wreck(vic, side ? 'side' : 'shunt', hitter, null, closing);
    return 0.7;
  };

  // ---- risk watching -----------------------------------------------------------------------------------------
  function watch(dt) {
    const p = pl(); if (p.wrecked || p.loose || G.state === 'countdown') { risks = {}; return; }
    const v = Math.hypot(p.vel.x, p.vel.z), q = World.nearest(p.pos.x, p.pos.z), sx = Math.sin(p.yaw), cz = Math.cos(p.yaw); p.road = q;
    let wrong = false;
    if (q && q.e.lanes && q.dist < 1 && v > 24 && !World.circuit.loop) { const f = World.at(q.e, q.s, 0, tmpAt), way = (p.vel.x * f.tx + p.vel.z * f.tz) / v; if (Math.abs(way) > 0.7) wrong = q.lat * Math.sign(way) < -1.4; }
    p.wrongWay = wrong; lasting('oncoming', wrong && p.grounded, dt);
    lasting('slide', p.sliding && v > 20 && p.slideT > 0.25, dt); lasting('air', !p.grounded && p.airTime > 0.3, dt);
    let draft = false;
    const near = (o, ordinary) => {
      const dx = o.pos.x - p.pos.x, dz = o.pos.z - p.pos.z; if (Math.abs(dx) > 40 || Math.abs(dz) > 40) { o.wasAhead = undefined; return; }
      const f = dx * sx + dz * cz, r = -dx * cz + dz * sx;
      if (f > 3 && f < 17 && Math.abs(r) < 2 && v > 40 && o.speed > 25 && Math.cos(angleTo(o.yaw, p.yaw)) > 0.8) draft = true;
      if (!ordinary || o.loose) return;
      const rel = Math.hypot(p.vel.x - o.vel.x, p.vel.z - o.vel.z), gap = Math.abs(r) - p.half.w - Math.abs(Math.cos(angleTo(o.yaw, p.yaw))) * o.half.w - Math.abs(Math.sin(angleTo(o.yaw, p.yaw))) * o.half.l;
      if (o.wasAhead && f < 0 && gap < 1.45 && rel > 13 && !o.shaved && G.time - (p.noShave || -9) > 0.6) { o.shaved = true; p.shaves = (p.shaves || 0) + 1; risk('shave', T.earn.shave); }
      o.wasAhead = f > 0;
    };
    for (const o of G.traffic) near(o, true); for (const o of G.cars) if (o !== p) near(o, false);
    lasting('draft', draft, dt);
  }
  const tmpAt = {};

  // ---- things to smash ---------------------------------------------------------------------------------------
  const CELL = 24, bins = new Map(), broken = new Set(), key = (x, z) => Math.floor(x / CELL) * 1000 + Math.floor(z / CELL);
  const put = (kind, item) => { const k = key(item.x, item.z); if (!bins.has(k)) bins.set(k, []); bins.get(k).push({ kind, item }); };
  for (const i of World.props) put('prop', i); for (const i of World.snitches) put('snitch', i); for (const i of World.boards) put('board', i); for (const i of World.gates) put('gate', i);
  function smashing(c) {
    const s = Math.sin(c.yaw), k = Math.cos(c.yaw);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const l = bins.get(key(c.pos.x + a * CELL, c.pos.z + b * CELL)); if (!l) continue;
      for (const o of l) {
        const i = o.item, prize = o.kind === 'snitch' || o.kind === 'board'; if (broken.has(i.id) || (prize && c !== pl())) continue;   // prizes are the player's to break
        if (World.circuit.loop && (o.kind === 'prop' || o.kind === 'snitch') && World.sdf(i.x, i.z) < 1) continue;   // cleared away for the race, see City
        const dx = i.x - c.pos.x, dz = i.z - c.pos.z; let f = Math.abs(dx * s + dz * k), r = Math.abs(-dx * k + dz * s);
        if (o.kind === 'gate' || o.kind === 'board') {
          // A thin panel: crossed when the car's middle comes within its length of the plane, inside its width.
          const px = Math.sin(i.yaw), pz = Math.cos(i.yaw); f = Math.abs(dx * px + dz * pz); r = Math.abs(dx * pz - dz * px);
          if (f > c.half.l + 0.4 || r > i.w / 2 + c.half.w * 0.5) continue; if (o.kind === 'board' && (c.pos.y + c.half.h < i.y - i.h / 2 || c.pos.y > i.y + i.h / 2)) continue;
        } else if (f > c.half.l + i.r || r > c.half.w + i.r || c.pos.y > World.ground(i.x, i.z) + 2.4) continue;
        broken.add(i.id); const you = c === pl(), first = you && o.kind !== 'prop' && G.found && !G.found[o.kind].has(i.id);
        if (first) G.found[o.kind].add(i.id);
        if (o.kind === 'prop') { c.vel.x *= 0.996; c.vel.z *= 0.996; } if (you && !c.wrecked) gain(c, T.earn[o.kind === 'prop' ? 'smash' : o.kind]);
        bus.emit('smash', { kind: o.kind, item: i, car: c, first });
      }
    }
  }
  R.mend = () => { broken.clear(); bus.emit('mend'); };
  R.broken = broken;

  // ---- getting back on the road --------------------------------------------------------------------------------
  const free = (x, z, me) => { for (const c of G.cars) if (c !== me && Math.hypot(c.pos.x - x, c.pos.z - z) < 13) return false; for (const c of G.traffic) if (Math.hypot(c.pos.x - x, c.pos.z - z) < 13) return false; return World.sdf(x, z) < -2 && World.rampH(x, z) === 0 && !World.inGap(x, z); };
  function respawn(c, speed = 34) {
    if (World.circuit.loop) return rejoin(c, speed);
    const q = c === pl() ? World.nearest(c.pos.x, c.pos.z, e => e.lanes > 0 || (e.cls === 'causeway')) : null; let x, z, yaw;
    if (c.kind === 'rival' && c.ai.line) {
      const l = c.ai.line; Rivals.rejoin(c); let i = Math.min(l.n - 3, c.ai.i + 2), side = 0;
      for (let n = 0; n < 60; n++) { const j = Math.min(l.n - 3, i + (n >> 1)), dx = l.x[j + 1] - l.x[j], dz = l.z[j + 1] - l.z[j], d = Math.hypot(dx, dz) || 1; side = n % 2 ? 4 : -4; x = l.x[j] - dz / d * side; z = l.z[j] + dx / d * side; yaw = Math.atan2(dx, dz); c.ai.i = j; if (free(x, z, c)) break; }
    } else {
      // Face the way the player was going, or toward the next stop.
      const f = World.at(q.e, q.s, 0, tmpAt); let d = (c.aimYaw !== undefined ? Math.cos(angleTo(c.aimYaw, Math.atan2(f.tx, f.tz))) : 1) >= 0 ? 1 : -1, s = q.s + d * 8, e = q.e;
      if (e.gap) { const mid = e.len / 2; if (Math.abs(s - mid) < 95) s = mid - d * 100; }   // give a run-up to the drawbridge
      const lanes = e.lanes ? Array.from({ length: e.lanes }, (_, k) => (k + 0.5) * e.laneW) : [3, -3];
      search: for (let n = 0; n < 40; n++) for (const lat of lanes) { const ss = clamp(s + d * n * 7, 6, e.len - 6), g = World.at(e, ss, lat * d, tmpAt); x = g.x; z = g.z; yaw = Math.atan2(g.tx * d, g.tz * d); if (free(x, z, c)) break search; }
      if (!free(x, z, c)) for (const o of G.traffic.slice()) if (Math.hypot(o.pos.x - x, o.pos.z - z) < 13) { G.traffic.splice(G.traffic.indexOf(o), 1); bus.emit('gone', { car: o }); }
    }
    back(c, x, z, yaw, speed);
  }
  function back(c, x, z, yaw, speed) {
    Physics.place(c, x, z, yaw, speed); c.wreckT = 0; c.damage = 0; c.wet = false; c.nudged = false; c.ghost = c === pl() && G.state === 'results' ? 1e9 : 2.2; c.how = null; c.wreckBy = null; c.ctl.surge = false;
    if (c.kind === 'rival') { Rivals.rejoin(c); c.ai.attack = 0; c.ai.cool = 3; }
    bus.emit('respawn', { car: c });
  }
  // On a circuit everyone, player or not, comes back the same way: where they went off, on the road, at the same speed.
  function rejoin(c, speed) {
    let g; const L = World.circuit.loop, at = c.prog === undefined ? World.round(c.pos.x, c.pos.z) : c.prog + LINE(L);
    for (let n = 0; n < 40; n++) { g = onLoop(L, at - (n >> 1) * 7, n % 2 ? 3.6 : -3.6); if (free(g.x, g.z, c)) break; }
    back(c, g.x, g.z, g.yaw, speed);
  }
  // A point on the circuit: metres from its first node, and metres to the right of the way round.
  function onLoop(L, s, lat) {
    s = ((s % L.len) + L.len) % L.len; const l = L.legs.find(o => s < o.from + o.e.len) || L.legs[0], u = s - l.from, g = World.at(l.e, l.dir > 0 ? u : l.e.len - u, lat * l.dir, {});
    return { x: g.x, z: g.z, yaw: Math.atan2(g.tx * l.dir, g.tz * l.dir) };
  }
  const LINE = L => Math.min(130, L.legs[0].e.len * 0.5);   // the start line, metres from the first node
  R.onLoop = onLoop; R.line = LINE;
  R.respawn = respawn;
  // Reset on request: costs time, mends nothing, and works once in five seconds.
  R.reset = () => { const p = pl(); if (p.wrecked || !/free|event/.test(G.state) || (G.event && G.event.type === 'pileup')) return; if (G.time < (p.resetAt || 0)) return; const hurt = p.damage; p.resetAt = G.time + 5; p.aimYaw = p.yaw; respawn(p, 8); p.damage = hurt; };
  R.skip = () => { const p = pl(); if (p && p.wrecked && p.wreckT > 0.7 && !(G.event && G.event.type === 'pileup')) p.wreckT = 99; };

  // ---- events ------------------------------------------------------------------------------------------------
  // Road distance from every node to a stop, so any car's distance to go is one lookup.
  function field(node) {
    const d = { [node]: 0 }, open = new Set([node]);
    while (open.size) { let n = null; for (const o of open) if (n === null || d[o] < d[n]) n = o; open.delete(n); for (const id of World.nodes[n].edges) { const e = World.edges[id], m = e.a === n ? e.b : e.a; if (e.gap) continue; const v = d[n] + e.len; if (d[m] === undefined || v < d[m]) { d[m] = v; open.add(m); } } }
    return d;
  }
  function toGo(c) {
    const e = G.event; if (c.stop >= e.stops.length) return 0;
    const q = c === pl() && c.road ? c.road : World.nearest(c.pos.x, c.pos.z), f = e.fields[c.stop], d = q.e.gap ? (q.s > q.e.len / 2 ? f[q.e.b] + q.e.len - q.s : f[q.e.a] + q.s) : Math.min(f[q.e.a] + q.s, f[q.e.b] + q.e.len - q.s);
    return d + e.after[c.stop];
  }

  function grid(ev) {
    const [a, b] = ev.from, e = World.edges.find(o => (o.a === a && o.b === b) || (o.a === b && o.b === a)), d = e.a === a ? 1 : -1; ev.edge = e; ev.d = d;
    const w = e.lanes > 2 ? 4.8 : 4.4, spots = [[34, 1], [42, -0.2], [50, 1], [58, -0.2], [66, 1], [74, -0.2]];
    return spots.map(([s, l]) => { const g = World.at(e, d > 0 ? s : e.len - s, (l * w + 2.4) * d, {}); return [g.x, g.z, Math.atan2(g.tx * d, g.tz * d)]; });
  }

  function newPlayer() {
    const v = G.preview, id = v ? v.car : G.career.car, own = G.career.owned[id];   // the garage shows cars you do not own yet
    const c = Physics.make(id, 'player', { name: 'You', look: (v && v.look) || (own ? own.look : Career.stock(id)), nerve: T.nerve.start, count: 0 }); c.spec = Career.spec(id);
    G.player = c; G.cars = [c]; Traffic.focus = c; return c;
  }
  const setState = s => { G.state = s; bus.emit('state', { state: s, paused: G.paused }); };
  R.setState = setState;

  // A clean slate: player at a spot, streets stocked.
  function clean(x, z, yaw, density, min, circuit) {
    const left = G.event; if (left && left.earned && !left.result) { Career.score(-left.count * ECONOMY.down.points); Career.add(-left.earned, 'forfeit'); }   // walked out: what it cost stays, what it paid does not
    if (World.circuit.loop && !circuit) { World.open(); bus.emit('circuit', { on: false }); } R.spot = null; bus.emit('spot', { spot: null });
    bus.emit('clear'); Traffic.reset(); R.slow = null;   // clear first: it takes the drawn cars off the lists being emptied
    G.timeScale = 1; risks = {}; burn = null; lastPlace = 0; R.mend(); G.event = null; Traffic.max = 46; Traffic.out = 440; Traffic.near = 0; Traffic.blind = false; Traffic.feed = null;
    const p = newPlayer(); Physics.place(p, x, z, yaw, 0); Traffic.density = density; Traffic.fill(min); return p;
  }

  R.free = (x, z, yaw) => {
    if (x === undefined && G.home) ({ x, z, yaw } = G.home);
    if (x === undefined) { const e = World.edgeOf('S2-S3'), g = World.at(e, 60, 7, {}); x = g.x; z = g.z; yaw = Math.atan2(g.tx, g.tz); }
    clean(x, z, yaw, 1.15, 60);
    for (const def of [RIVALS[2], RIVALS[0]]) { const c = Rivals.make(def); G.cars.push(c); c.ai.loop = true; near(c, 160 + G.cars.length * 60); }
    setState('free');
  };

  // The menu: the chosen car parked in the square by the fountain, with the town going about its business.
  R.show = quiet => { clean(196, 330, -2.2, 0.7, 60); if (!quiet) setState('menu'); };

  // Put a rival on the player's road, ahead or behind, out of the way, and let it wander on from there.
  function near(c, away) {
    const p = pl(), q = World.nearest(p.pos.x, p.pos.z, e => e.lanes > 0), f = World.at(q.e, q.s, 0, tmpAt), d = Math.cos(angleTo(p.yaw, Math.atan2(f.tx, f.tz))) >= 0 ? 1 : -1;
    let e = q.e, dir = d, s = (d > 0 ? q.s : e.len - q.s) + away;
    for (let g = 0; g < 8 && (s > e.len - 20 || s < 10); g++) {
      const fwd = s > 0, node = fwd ? (dir > 0 ? e.b : e.a) : (dir > 0 ? e.a : e.b), yaw = (i => Math.atan2(e.tx[i] * dir, e.tz[i] * dir))(node === e.b ? e.n - 1 : 0); let best = null, bb = 9;
      for (const id of World.nodes[node].edges) { const o = World.edges[id]; if (o === e || !o.lanes) continue; const od = (o.a === node) === fwd ? 1 : -1, j = o.a === node ? 0 : o.n - 1, bend = Math.abs(angleTo(yaw, Math.atan2(o.tx[j] * od, o.tz[j] * od))); if (bend < bb) { bb = bend; best = [o, od]; } }
      if (!best) { s = clamp(s, 25, e.len - 25); break; } if (fwd) s -= e.len; e = best[0]; dir = best[1]; if (!fwd) s += e.len;
    }
    s = clamp(s, 12, e.len - 25);
    Rivals.wanderFrom(c, e, dir, s); const l = c.ai.line; let j = 0;
    for (; j < Math.min(30, l.n - 4); j++) if (free(l.x[j], l.z[j], c)) break;
    Physics.place(c, l.x[j], l.z[j], Math.atan2(l.x[j + 1] - l.x[j], l.z[j + 1] - l.z[j]), Math.max(30, p.speed * 0.95)); c.ai.i = j; c.ghost = 1; c.damage = 0; c.wreckT = 0; c.wreckBy = null; c.wet = false; c.far = 0;
    bus.emit('respawn', { car: c });
  }
  R.near = near;

  R.start = id => {
    const round = CIRCUITS.find(c => c.id === id); if (round) return race10(round);
    const def = EVENTS.find(e => e.id === id); if (!def) return;
    const spots = grid({ from: def.from }), race = def.type === 'race', slot = race ? 3 : 1;
    const p = clean(...spots[slot], def.traffic, race ? 70 : 60);
    const e = G.event = { def, type: def.type, t: 0, count: 0, score: 0, mult: 1, hits: 0, armed: 0, need: def.medal, result: null, stops: [], stop: 0 };
    grid(Object.assign(e, { from: def.from }));
    if (race) {
      e.stops = def.stops.map(n => { const m = World.nodes[n], l = MAP.landmarks.find(o => o.node === n); return { x: m.x, z: m.z, node: n, name: l ? l.name : 'Marker' }; });
      e.fields = def.stops.map(field); e.after = []; let sum = 0; for (let i = def.stops.length - 1; i >= 0; i--) { e.after[i] = sum; if (i) sum += e.fields[i][def.stops[i - 1]]; }
    }
    const sweep = () => { for (let i = G.traffic.length - 1; i >= 0; i--) { const t = G.traffic[i]; if (Math.hypot(t.pos.x - p.pos.x, t.pos.z - p.pos.z) < 90) { G.traffic.splice(i, 1); bus.emit('gone', { car: t }); } } };
    RIVALS.slice(0, def.rivals || 0).forEach((r, i) => {
      const c = Rivals.make(r), s = spots[i < slot ? i : i + 1]; G.cars.push(c); c.stop = 0; c.nerve = 50;
      Physics.place(c, ...s, 0);
      if (race) {
        const taste = {}; Rivals.plan(c, e.edge, e.d, def.stops, o => taste[o.id] || (taste[o.id] = 0.9 + G.rnd() * 0.22));   // everyone likes their own roads
      } else { c.ai.loop = true; Rivals.follow(c, [{ e: e.edge, dir: e.d }, ...Rivals.wander(e.edge, e.d, 2600).slice(1)], 20); Rivals.rejoin(c); }
    });
    p.stop = 0; e.racers = G.cars.length;
    if (def.time) e.left = def.time;
    if (def.type === 'pileup') {   // everything happens round one junction, so that is where the traffic goes
      p.nerve = p.nerveMax; e.at = World.nodes[def.target]; const m = e.at; Traffic.focus = { pos: { x: m.x, z: m.z }, vel: { x: 0, z: 0 } }; Traffic.max = 64; Traffic.out = 260; Traffic.near = 130; Traffic.blind = true; Traffic.feed = def.target; Traffic.reset(); Traffic.pack(def.target); Traffic.fill(100);
    }
    sweep();   // keep the start clear of ordinary cars
    e.go = 3.2; e.beep = 4; if (race) for (const c of G.cars) c.dist = toGo(c); e.dist = p.dist;
    setState('countdown');
  };
  // Ten on the grid of a closed circuit. The field is drawn once, here, and nothing about it changes during the race.
  function race10(def) {
    const L = World.close(def.nodes), line = LINE(L), spot = i => onLoop(L, line - 8 - i * 6.5, i % 2 ? 3.7 : -3.7), mine = 7, s = spot(mine);
    bus.emit('circuit', { on: true, id: def.id });
    const p = clean(s.x, s.z, s.yaw, 0, 60, true), e = G.event = { def, circuit: def, type: 'circuit', loop: L, laps: def.laps, t: 0, count: 0, earned: 0, lost: 0, score: 0, hits: 0, stops: [], stop: 0, need: [1, 2, 3], lap: 1, lapT: 0, best: 0, place: mine + 1, result: null };
    // The rival you still have to beat turns up; once they are all beaten, or now and then before, an old one wants a rematch.
    const now = Career.rung(), old = LADDER.filter(l => !now || LADDER.indexOf(l) < LADDER.indexOf(now)), pick = old.length && (!now || G.rnd() < 0.3) ? old[G.rnd() * old.length | 0] : now, star = RIVALS.find(r => r.id === pick.id);
    e.rival = { id: star.id, name: star.name, rematch: pick !== now, wins: G.career.wins[star.id] | 0, need: pick.wins };
    const names = FIELD.slice(); while (names.length > 8) names.splice(G.rnd() * names.length | 0, 1); names.splice(3, 0, star);
    names.forEach((r, i) => {
      const f = def.field, named = r === star, car = named && f.cars.includes(star.car) ? star.car : f.cars[G.rnd() * f.cars.length | 0], up = {}; for (const k in UPGRADES) up[k] = Math.min(3, f.up + (named && pick !== now ? 1 : 0));
      const c = Rivals.make({ id: r.id, name: r.name, car, temper: r.temper, nerve: r.nerve, skill: f.skill + (named ? 0.015 : (G.rnd() - 0.5) * 0.05), paint: 0 }), g = spot(i < mine ? i : i + 1), n = r.id.charCodeAt(0) + r.id.length * 7;
      c.spec = Career.spec(car, up); c.star = named; c.nerve = 40; G.cars.push(c);
      c.look = Object.assign(Career.stock(car), { paint: CARS[car].paints[n % 4], second: ['#e8e2d4', '#23262b', '#c8452b', '#e9b824'][n % 3 + (n % 2)], livery: n % LOOKS.livery.length, rims: n % LOOKS.rims.length, wing: n % 4, kit: f.up > 1 ? n % 3 : 0 });
      Physics.place(c, g.x, g.z, g.yaw, 0); Rivals.circuit(c, L);
    });
    G.cars.forEach(c => { c.prog = progress(c, L); c.lap = 1; c.lapAt = 0; });
    e.go = 3.2; e.beep = 4; setState('countdown');
  }
  // Metres raced: negative on the grid, zero at the line, one circuit length per lap. Moves by the shorter way round, so driving backwards loses ground.
  function progress(c, L) { let d = World.round(c.pos.x, c.pos.z) - LINE(L) - (c.prog || 0); d = ((d % L.len) + L.len * 1.5) % L.len - L.len / 2; return (c.prog || 0) + d; }
  R.again = () => { const e = G.event; if (e) R.start(e.def.id); else R.free(); };

  function finish(medal, headline, stats, value) {
    const e = G.event, id = e.def.id, rec = (G.records = G.records || {})[id], lower = e.type === 'race', better = !rec || rec.best === undefined || (lower ? value < rec.best : value > rec.best), rank = m => ['bronze', 'silver', 'gold'].indexOf(m);
    const rows = lower ? order().map((c, i) => ({ place: i + 1, name: c === pl() ? 'You' : c.name, car: c.spec.name, value: c.time ? clock(c.time) : c.dist > 0 ? `${(c.dist / 1000).toFixed(1)} km back` : '', you: c === pl() })) : [];
    G.records[id] = { medal: rank(medal) > rank(rec && rec.medal) ? medal : (rec && rec.medal) || medal, best: better ? value : rec.best };
    const again = rank(medal) <= rank(rec && rec.medal), fee = medal ? Math.round(ECONOMY.medal[medal] * (again ? ECONOMY.medal.again : 1)) : 0, money = medal ? [[`${medal[0].toUpperCase()}${medal.slice(1)} medal${again ? ', again' : ''}`, fee]] : []; if (medal) Career.add(fee, 'prize');
    if (e.earned) money.push(['Scraps', e.earned]); if (e.lost) money.push(['Scrapped', -e.lost]);
    e.result = { medal, headline, stats, rows, money, total: money.reduce((n, m) => n + m[1], 0), record: better && value > 0 }; if (e.type !== 'pileup') pl().ghost = 1e9;   // it is over: nobody wrecks you while you read
    bus.emit('results', e.result); setState('results');
  }
  const clock = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`, cash = n => '£' + Math.round(n).toLocaleString('en-GB');
  R.clock = clock; R.cash = cash;
  const order = () => G.cars.slice().sort((a, b) => (a.time || 1e9) - (b.time || 1e9) || (G.event.type === 'circuit' ? b.prog - a.prog : a.dist - b.dist));
  R.order = order;

  // A circuit is over when the player crosses the line for the last time, or 45 s after everyone else has.
  function flag(e) {
    const p = pl(), list = order(), at = list.indexOf(p) + 1, first = list[0], prize = Career.prize(e.circuit, at), c = G.career, was = c.results[e.circuit.id], money = [[`Prize, ${at}${['th', 'st', 'nd', 'rd'][at < 4 ? at : 0]} place`, prize]];
    let points = ECONOMY.points[at - 1], opened = null; const tier = Career.tier(), star = G.cars.find(o => o.star), beat = list.indexOf(star) + 1 > at;
    if (beat) { opened = Career.beat(e.rival.id); points += ECONOMY.grudge.points; money.push([`Beat ${star.name}`, ECONOMY.grudge.pay]); }
    if (e.earned) money.push(['Scraps', e.earned]); if (e.lost) money.push(['Scrapped', -e.lost]);
    Career.score(points); Career.add(prize + (beat ? ECONOMY.grudge.pay : 0), 'prize'); if (!was || at < was) c.results[e.circuit.id] = at;
    // Cars still out are given the gap they have now, at their own average pace.
    const eta = o => o.time || e.t + (e.laps * e.loop.len - o.prog) / Math.max(20, o.prog / e.t), rows = list.map((o, i) => ({ place: i + 1, name: o === p ? 'You' : o.name, car: o.spec.name, value: i ? `+${(eta(o) - eta(first)).toFixed(1)} s` : clock(eta(o)), scraps: o.count || 0, you: o === p, star: !!o.star }));
    e.place = at; e.result = { medal: ['gold', 'silver', 'bronze'][at - 1] || null, headline: at === 1 ? 'You won it' : at <= 3 ? 'On the podium' : at <= 6 ? 'Paid for the petrol' : 'Long way back', rows, money, total: money.reduce((n, m) => n + m[1], 0), points: points + (e.count || 0) * ECONOMY.down.points,
      stats: [['Time', p.time ? clock(p.time) : 'Not finished'], ['Best lap', e.best ? clock(e.best) : 'None'], ['Scraps', e.count], ['Wrecked', p.wrecks || 0]], opened, tier: Career.tier() > tier ? Career.tier() : null, record: !was || at < was };
    p.ghost = 1e9; bus.emit('results', e.result); setState('results');
  }

  let beat30 = 0;
  const EV = {
    circuit(e, dt) {
      const p = pl(), L = e.loop; if (!p.time) e.lapT = e.t - p.lapAt; if (++beat30 % 4) return;
      for (const c of G.cars) {
        c.prog = progress(c, L); if (c.time || c.prog < c.lap * L.len) continue;
        const t = e.t - (c.prog - c.lap * L.len) / Math.max(5, c.speed), took = t - c.lapAt; c.lapAt = t; c.fast = Math.min(c.fast || 1e9, took); c.lap++;   // the moment it crossed, not the moment we looked
        if (c.lap > e.laps) c.time = t; if (c === p) { e.best = c.fast; e.lap = Math.min(e.laps, c.lap); bus.emit('lap', { lap: c.lap, left: e.laps - c.lap + 1, time: took, best: took === c.fast }); }
      }
      const list = order(), at = list.indexOf(p); e.place = p.place = at + 1; if (lastPlace && e.place !== lastPlace) bus.emit('place', { place: e.place, was: lastPlace }); lastPlace = e.place;
      const gap = o => o && { name: o.name, gap: Math.abs(o.prog - p.prog) / Math.max(20, p.speed, o.speed) }; e.ahead = gap(list[at - 1]) || null; e.behind = gap(list[at + 1]) || null;
      if (G.cars.every(c => c === p || c.time)) e.late = (e.late || 0) + dt * 4; if (p.time || e.late > 45) flag(e);
    },
    race(e, dt) {
      const p = pl();
      for (const c of G.cars) {
        if (c.time) continue;
        const s = e.stops[c.stop]; if (s && Math.hypot(c.pos.x - s.x, c.pos.z - s.z) < 42) { c.stop++; if (c === p) e.stop = c.stop; bus.emit('checkpoint', { car: c, index: c.stop, left: e.stops.length - c.stop }); }
        if (c.stop >= e.stops.length) { c.time = e.t; c.dist = 0; if (c !== p) c.ai.loop = true; }
      }
      routeT -= dt; if (routeT <= 0) { routeT = 0.1; for (const c of G.cars) if (!c.time) c.dist = toGo(c); e.dist = p.dist; e.place = order().indexOf(p) + 1; p.place = e.place; if (lastPlace && e.place !== lastPlace) bus.emit('place', { place: e.place, was: lastPlace }); lastPlace = e.place; }
      if (G.cars.every(c => c === p || c.time)) e.late = (e.late || 0) + dt;
      if (p.time || e.late > 45) { const at = order().indexOf(p) + 1; e.place = at; finish(p.time && ['gold', 'silver', 'bronze'][e.need.findIndex(n => at <= n)] || null, at === 1 ? 'First home' : at <= 3 ? 'On the board' : 'Off the pace', [['Time', p.time ? clock(p.time) : 'Not finished'], ['Scraps', e.count], ['Wrecked', p.wrecks || 0], ['Shaves', p.shaves || 0], ['Top speed', `${Math.round((p.best || 0) * 3.6)} km/h`]], p.time); }
    },
    tally(e, dt) {
      const p = pl(); e.left -= dt;
      if (e.left <= 0 && !p.wrecked) { e.left = 0; const m = ['gold', 'silver', 'bronze'][e.need.findIndex(n => e.count >= n)] || null; finish(m, m ? 'Scrap merchant' : 'Slim pickings', [['Scraps', e.count], ['Time driven', clock(e.t)], ['Wrecked', p.wrecks || 0], ['Shaves', p.shaves || 0]], e.count); }
      e.left = Math.max(0, e.left);
    },
    pileup(e, dt) {
      const p = pl();
      // The clock is the run-up; once you are in it, the pile-up runs until it goes quiet.
      if (e.live === undefined) { e.left -= dt; const off = Math.hypot(p.pos.x - e.at.x, p.pos.z - e.at.z); if (p.wrecked || off < 30 || (e.hits > 0 && off < 90)) e.live = 0; else if (e.left <= 0) e.live = 9; }
      else {
        e.live += dt; e.armed = Math.min(1, e.armed + dt * 0.16);   // a poor hit still earns one blast
        e.left = Math.max(0, 14 + (e.blasts || 0) * 2 - e.live);
        if (!p.wrecked && (e.live > 2.5 || p.speed < 8)) R.wreck(p, 'traffic', null, null, 24);
        if (p.wrecked && e.armed >= 1 && p.ctl.surge && (e.blasts || 0) < 3) blast(p, e);
        if (e.left <= 0) { const m = ['gold', 'silver', 'bronze'][e.need.findIndex(n => e.score >= n)] || null; finish(m, m === 'gold' ? 'Absolute carnage' : m ? 'Proper mess' : 'Barely a dent', [['Damage', cash(e.score)], ['Vehicles', e.hits], ['Top multiplier', `x${e.mult}`], ['Blasts', e.blasts || 0]], e.score); }
      }
    },
  };

  function blast(p, e) {
    e.armed = 0; e.blasts = (e.blasts || 0) + 1; p.rest = 0;
    p.vel.y += 11; p.vel.x += p.ctl.steer * -Math.cos(p.camYaw || p.yaw) * 8; p.vel.z += p.ctl.steer * Math.sin(p.camYaw || p.yaw) * 8; p.w.set((G.rnd() - 0.5) * 7, (G.rnd() - 0.5) * 5, (G.rnd() - 0.5) * 7);
    push(p, 17, 19, p);
    bus.emit('blast', { car: p, pos: p.pos }); R.slow = { t: 0, len: 1.1, to: 0.3, kind: 'blast' };
  }

  // ---- clocks ------------------------------------------------------------------------------------------------
  let look = 0; R.spot = null;
  R.step = dt => {
    const p = pl(), e = G.event;
    for (const t of G.traffic) if (t.fuse < 9 && (t.fuse -= dt) <= 0) explode(t);
    for (const c of G.cars) {
      surge(c, dt);
      if (c.kind === 'rival' && !c.wrecked) { gain(c, 7 * dt); }
      smashing(c);
      if (!c.wrecked) { if (c.pos.y < -20) respawn(c); }
      else if (c === p) {   // Last Word: lean on the wreck to steer it into somebody
        const k = p.ctl.steer, y = p.camYaw === undefined ? p.yaw : p.camYaw; if (k && p.rest < 0.6) { p.vel.x += -Math.cos(y) * k * 13 * dt; p.vel.z += Math.sin(y) * k * 13 * dt; p.nudged = true; }
      }
      if (c !== p && c.wrecked) { c.wreckT += dt; if (c.wreckT > (e && e.type === 'tally' ? 2.6 : 3.2)) { if (e && e.type === 'circuit') respawn(c); else if (e && e.type === 'race') respawn(c, 45); else near(c, e ? (G.rnd() < 0.65 ? 95 : -45) : G.rnd() < 0.5 ? 150 : -70); } }
    }
    // Turning in on a rival right beside you pulls you onto them.
    if (!p.loose && p.grounded && Math.abs(p.ctl.steer) > 0.25 && p.speed > 25) for (const c of G.cars) {
      if (c === p || c.wrecked || c.ghost > 0) continue; const s = Math.sin(p.yaw), k = Math.cos(p.yaw), dx = c.pos.x - p.pos.x, dz = c.pos.z - p.pos.z, f = dx * s + dz * k, r = -dx * k + dz * s;
      if (Math.abs(f) < 5.5 && Math.abs(r) < 6.5 && r * p.ctl.steer > 0) { const j = T.lunge * p.ctl.steer * dt; p.vel.x += -k * j; p.vel.z += s * j; break; }
    }
    watch(dt);
    if (G.state === 'free' && ++look % 12 === 0) { const s = Math.abs(p.speed) < 8 && !p.wrecked && World.spots.find(o => Math.hypot(o.x - p.pos.x, o.z - p.pos.z) < 9) || null; if (s !== R.spot) { R.spot = s; bus.emit('spot', { spot: s }); } }
    if (!p.wrecked) { p.best = Math.max(p.best || 0, p.speed); p.aimYaw = p.speed > 5 ? Math.atan2(p.vel.x, p.vel.z) : p.yaw; }
    // Outside a race, rivals who have lost the player turn up again nearby.
    if (e && e.type === 'tally' || G.state === 'free') for (const c of G.cars) if (c !== p && !c.wrecked) {
      const dx = c.pos.x - p.pos.x, dz = c.pos.z - p.pos.z, r = Math.hypot(dx, dz), lim = e ? 170 : 420; c.far = r > lim ? (c.far || 0) + dt : 0;
      if (c.far > (e ? 1.2 : 6)) near(c, e ? (G.rnd() < 0.7 ? 110 : -50) : G.rnd() < 0.6 ? 170 : -80);
    }
    if (G.state === 'event' && e) { e.t += dt; EV[e.type](e, dt); }
  };

  // Real time: slow motion, the player's wreck clock, the countdown.
  R.frame = rdt => {
    const p = pl(), s = R.slow; if (!p) return;
    if (s) {
      s.t += rdt; const u = s.t / s.len;
      G.timeScale = s.kind === 'player' ? (s.t < 1.5 ? T.slow.player : lerp(T.slow.player, 0.9, smooth(1.5, s.len, s.t))) : lerp(s.to, 1, smooth(0.45, 1, u));
      if (u >= 1) { R.slow = null; G.timeScale = 1; }
    } else G.timeScale = 1;
    const pile = G.event && G.event.type === 'pileup';
    if (p.wrecked && !(pile && G.state === 'results')) { if (!p.wreckT) p.wrecks = (p.wrecks || 0) + 1; p.wreckT += rdt; if (p.wreckT > T.wreckTime && !pile) { R.slow = null; G.timeScale = 1; respawn(p); } }
    if (G.state === 'countdown') {
      const e = G.event; e.go -= rdt; const n = Math.max(0, Math.ceil(e.go)); if (n < e.beep) { e.beep = n; bus.emit('countdown', { n }); }
      if (e.go <= 0) setState('event');
    }
  };
  return R;
})();
