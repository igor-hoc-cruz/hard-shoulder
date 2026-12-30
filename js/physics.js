'use strict';
// Vehicle physics at a fixed 120 steps a second.
//   driving   an arcade model: the car has a travel direction and a body angle on top of it. Steering turns the travel
//             direction as fast as grip allows; a slide turns it harder and lets the body hang out.
//   loose     wrecked and shoved cars are tumbling boxes with real contacts at their corners.
// Who gets wrecked, and who gets the credit, is decided in rules.js through Physics.onContact and Physics.onWall.

const Physics = (() => {
  const DT = 1 / 120, V = THREE.Vector3, Q = THREE.Quaternion;
  const v1 = new V(), v2 = new V(), v3 = new V(), n1 = new V(), r1 = new V(), q1 = new Q(), eul = new THREE.Euler(0, 0, 0, 'YXZ'), dir = { x: 0, z: 0 };
  let nextId = 1;
  const P = { DT, onContact: null, onWall: null, onWater: null };

  P.make = (specId, kind, extra) => {
    const spec = CARS[specId] || TRAFFIC[specId];
    return Object.assign({
      id: nextId++, kind, spec, specId, half: spec.half, paint: 0, name: spec.name || '',
      pos: new V(), quat: new Q(), vel: new V(), prevPos: new V(), prevQuat: new Q(), yaw: 0, pitch: 0, roll: 0, kick: 0,
      ctl: { steer: 0, throttle: 0, brake: 0, surge: false, slide: false },
      steer: 0, throttle: 0, brake: 0, speed: 0, slip: 0, rpm: 0, gear: 1, spin: 0,
      surging: false, sliding: false, slideDir: 0, slideT: 0, grounded: true, airTime: 0, slopeV: 0,
      power: 1, skillCap: 1, nerve: 0, nerveMax: TUNE.nerve.base,
      wrecked: false, wreckT: 0, damage: 0, shaken: 0, ghost: 0, lastHit: null, loose: false, w: new V(), rest: 0, hitCd: 0,
    }, extra);
  };

  // Put a car on the road, facing yaw, already rolling at `speed`.
  P.place = (c, x, z, yaw, speed = 0) => {
    c.pos.set(x, World.h(x, z), z); c.yaw = yaw; c.vel.set(Math.sin(yaw) * speed, 0, Math.cos(yaw) * speed); c.speed = speed;
    c.pitch = c.roll = c.kick = c.steer = c.slip = c.slopeV = c.airTime = c.shaken = c.rest = 0; c.grounded = true; c.sliding = c.surging = c.wrecked = c.loose = false; c.lastHit = null; c.w.set(0, 0, 0);
    level(c, 1); orient(c); c.prevPos.copy(c.pos); c.prevQuat.copy(c.quat);
  };

  // Ease pitch and roll toward the slope under the car.
  function level(c, k) {
    World.normal(c.pos.x, c.pos.z, n1);
    const s = Math.sin(c.yaw), o = Math.cos(c.yaw), up = -(n1.x * s + n1.z * o) / n1.y, right = -(n1.x * -o + n1.z * s) / n1.y;
    c.pitch += (Math.atan(up) - c.pitch) * k; c.roll += (Math.atan(right) - c.roll) * k;
  }
  const orient = c => { eul.set(-c.pitch, c.yaw, -c.roll); c.quat.setFromEuler(eul); };

  // ---- driving -----------------------------------------------------------------------------------------------
  function drive(c, dt) {
    const sp = c.spec, k = c.ctl, vel = c.vel;
    c.shaken = Math.max(0, c.shaken - dt); c.ghost = Math.max(0, c.ghost - dt); c.hitCd = Math.max(0, c.hitCd - dt);
    // A shaken car answers the wheel slowly; everyone's steering is quicker to straighten than to turn in.
    const want = clamp(k.steer, -1, 1) * (c.shaken > 0 ? 0.55 : 1), back = Math.abs(want) < Math.abs(c.steer) || want * c.steer < 0;
    c.steer = approach(c.steer, want, (back ? 9 : 5.5) * dt);
    c.throttle = k.throttle; c.brake = k.brake;

    let sx = Math.sin(c.yaw), cz = Math.cos(c.yaw), vf = vel.x * sx + vel.z * cz;
    const sp2 = Math.hypot(vel.x, vel.z);
    if (c.grounded) {
      const top = sp.top * c.power * (c.surging ? TUNE.surge.top : 1);
      let a = 0;
      if (k.brake > 0.05) a = vf > 0.6 ? -sp.brake * k.brake : vf > -15 ? -14 * k.brake : 0;
      else {
        const t = Math.max(k.throttle, c.surging ? 1 : 0), x = Math.max(0, vf) / top;
        if (t > 0.02) a = vf > top ? -(vf - top) * 1.1 : t * (sp.accel * c.power * (1 - x * x * x) + (c.surging ? TUNE.surge.accel * (1 - x * x) : 0));
        else a = -Math.sign(vf) * Math.min(Math.abs(vf) / dt, 4 + Math.abs(vf) * 0.05);
        if (vf < 0 && t > 0.02) a = sp.brake * t;
      }
      a -= TUNE.gravity * Math.sin(c.pitch) * 0.3;

      // Slides start with the slide button, or a dab of brake while turning.
      const lock = Math.abs(c.steer);
      if (!c.sliding && vf > 19 && lock > 0.3 && (k.slide || (k.brake > 0.25 && lock > 0.45))) { c.sliding = true; c.slideDir = Math.sign(c.steer); c.slideT = 0; }
      if (c.sliding) {
        c.slideT += dt;
        const along = c.steer * c.slideDir;
        if (vf < 13 || along < -0.35 || (c.slideT > 0.25 && Math.abs(along) < 0.12 && !k.slide) || (k.throttle < 0.05 && !c.surging && k.brake < 0.05 && !k.slide && c.slideT > 0.3)) c.sliding = false;
      }

      if (vf > 3 && sp2 > 3) {
        let head = Math.atan2(vel.x, vel.z), hang = angleTo(head, c.yaw), v = sp2, turn, lean, rate;
        if (c.sliding) {
          const along = c.steer * c.slideDir;                                 // 1: steering further in, -1: catching it
          turn = c.slideDir * sp.slide / Math.max(v, 16) * clamp(0.5 + 0.6 * along, 0, 1.1);
          lean = c.slideDir * lerp(0.1, 0.6, (along + 1) / 2) * smooth(12, 34, v); rate = 4.2;
          v -= (k.brake > 0.05 ? 0 : 3.2 + 5 * Math.max(0, along)) * dt;     // a slide costs a little speed, braking has its own cost
        } else {
          turn = c.steer * Math.min(sp.grip / Math.max(v, 1), 1.9 * Math.min(1, v / 9));
          lean = c.steer * 0.05; rate = c.shaken > 0 ? 3 : 8;
          v -= Math.abs(c.steer) * v * 0.055 * dt;
        }
        // Steering right turns the heading down (yaw grows to the left).
        head -= turn * dt; hang += (-lean - hang) * ease(rate, dt) + c.kick * dt;
        v = Math.max(0, v + a * Math.cos(hang) * dt);
        vel.x = Math.sin(head) * v; vel.z = Math.cos(head) * v; c.yaw = head + hang;
        c.slip = Math.sin(hang) * v;
      } else {
        // Crawling and reversing: turn like a trolley and kill any sideways motion.
        c.sliding = false;
        c.yaw -= c.steer * 1.9 * clamp(vf / 7, -1, 1) * dt - c.kick * dt;
        sx = Math.sin(c.yaw); cz = Math.cos(c.yaw); const side = (vel.x * -cz + vel.z * sx) * Math.exp(-7 * dt); vf += a * dt;
        vel.x = sx * vf - cz * side; vel.z = cz * vf + sx * side; c.slip = side;
      }
    } else {
      c.sliding = false;
      c.yaw -= c.steer * 0.55 * dt - c.kick * dt;
    }
    c.kick *= Math.exp(-3.2 * dt);

    move(c, dt);
    if (c.loose) return;
    walls(c, dt);
    if (c.loose) return;

    // Read-outs for sound, picture and HUD.
    c.speed = vel.x * Math.sin(c.yaw) + vel.z * Math.cos(c.yaw);
    const g = Math.abs(c.speed) / (sp.top * 1.02) * 6, gear = clamp(Math.floor(g) + 1, 1, 6);
    if (gear !== c.gear) c.gear = gear;
    c.rpm += (clamp(gear === 6 ? 0.45 + (g - 5) * 0.5 : 0.38 + (g - gear + 1) * 0.62, 0, 1) * (c.grounded ? 1 : 1.12) - c.rpm) * ease(12, dt);
    c.spin += c.speed / 0.34 * dt;
  }

  // Move, then settle on the surface, take off from it, or run into the side of something raised.
  function move(c, dt) {
    const p = c.pos, ox = p.x, oz = p.z, before = World.h(ox, oz);
    p.x += c.vel.x * dt; p.z += c.vel.z * dt;
    const gh = World.h(p.x, p.z);
    if (gh - Math.max(p.y, before) > 0.5 && gh - p.y > 0.5) {   // the side of a ramp or the far leaf of the bridge
      const v = Math.hypot(c.vel.x, c.vel.z) || 1; n1.set(c.vel.x / v, 0, c.vel.z / v); p.x = ox; p.z = oz;
      c.vel.x *= -0.25; c.vel.z *= -0.25;
      if (P.onWall) P.onWall(c, n1, v);
      return;
    }
    if (c.grounded) {
      const slope = (gh - before) / dt; c.slopeV += (slope - c.slopeV) * ease(40, dt);
      c.vel.y = Math.min(c.vel.y - TUNE.gravity * dt, 60); const fly = p.y + c.vel.y * dt;
      if (fly > gh + 0.03 && c.vel.y > slope + 0.6) {
        p.y = fly; c.airTime += dt;
        if (fly > gh + 0.22) c.grounded = false;
      } else { p.y = gh; c.vel.y = c.slopeV; c.airTime = 0; }
      level(c, ease(16, dt));
    } else {
      c.airTime += dt; c.vel.y -= TUNE.gravity * dt; p.y += c.vel.y * dt;
      const hv = Math.hypot(c.vel.x, c.vel.z); c.pitch += (Math.atan2(c.vel.y, hv + 6) * 0.7 - c.pitch) * ease(2.2, dt); c.roll *= Math.exp(-1.5 * dt);
      if (p.y <= gh) {
        const hit = (gh - before) / dt - c.vel.y, air = c.airTime;
        p.y = gh; c.vel.y = c.slopeV = clamp((gh - before) / dt, -20, 20); c.grounded = true; c.airTime = 0;
        if (air > 0.25) { bus.emit('land', { car: c, air }); if (P.onLand) P.onLand(c, hit, air); }
      }
    }
    if (p.y < -1.2 && P.onWater) P.onWater(c);
    orient(c);
  }

  // Three circles along the car against the wall field.
  function walls(c) {
    const R = c.half.w + 0.06, reach = c.half.l - R;
    for (let i = -1; i <= 1; i++) {
      const sx = Math.sin(c.yaw), cz = Math.cos(c.yaw), x = c.pos.x + sx * reach * i, z = c.pos.z + cz * reach * i, pen = World.sdf(x, z) + R;
      if (pen <= 0) continue;
      World.wallDir(x, z, dir); if (!dir.x && !dir.z) continue;
      c.pos.x -= dir.x * pen; c.pos.z -= dir.z * pen;
      const vn = c.vel.x * dir.x + c.vel.z * dir.z; if (vn <= 0) continue;
      const rub = Math.min(0.3, vn * 0.011);
      c.vel.x -= dir.x * vn * 1.22; c.vel.z -= dir.z * vn * 1.22; c.vel.x *= 1 - rub; c.vel.z *= 1 - rub;
      // Swing the nose along the wall instead of leaving the car stuck pointing at it.
      c.kick += clamp((sx * dir.z - cz * dir.x) * i * -vn * 0.12, -2.5, 2.5);
      n1.set(dir.x, 0, dir.z);
      if (P.onWall) { P.onWall(c, n1, vn); if (c.loose) return; }
    }
  }

  // ---- loose bodies ------------------------------------------------------------------------------------------
  // pos stays the point on the car's floor under its middle, so the same model works driving and tumbling.
  P.loosen = (c, spin) => {
    if (c.loose) return;
    c.loose = true; c.rest = 0; c.sliding = c.surging = false; c.w.set(0, 0, 0); if (spin) c.w.copy(spin);
  };

  const inertia = c => (c.half.w * c.half.w * 4 + c.half.l * c.half.l * 4 + c.half.h * c.half.h) / 14;   // per unit of mass
  // Change a body's motion by an impulse per unit mass, j, at offset r from its middle.
  function push(c, r, jx, jy, jz) {
    c.vel.x += jx; c.vel.y += jy; c.vel.z += jz;
    const I = inertia(c); c.w.x += (r.y * jz - r.z * jy) / I; c.w.y += (r.z * jx - r.x * jz) / I; c.w.z += (r.x * jy - r.y * jx) / I;
  }
  const pointVel = (c, r, out) => out.set(c.vel.x + c.w.y * r.z - c.w.z * r.y, c.vel.y + c.w.z * r.x - c.w.x * r.z, c.vel.z + c.w.x * r.y - c.w.y * r.x);
  // Stop point r of the body along normal n (pointing out of the surface), with bounce and friction.
  function bounce(c, r, n, rest, mu) {
    pointVel(c, r, v2); const vn = v2.dot(n); if (vn >= 0) return 0;
    const I = inertia(c), k = v3.crossVectors(r, n).lengthSq() / I + 1, j = -(1 + (vn < -2.5 ? rest : 0)) * vn / k;
    push(c, r, n.x * j, n.y * j, n.z * j);
    pointVel(c, r, v2); const t = v2.addScaledVector(n, -v2.dot(n)), sp = t.length();
    if (sp > 0.05) { t.multiplyScalar(1 / sp); const kt = v3.crossVectors(r, t).lengthSq() / I + 1, jt = -Math.min(mu * j, sp / kt); push(c, r, t.x * jt, t.y * jt, t.z * jt); }
    return -vn;
  }

  function tumble(c, dt) {
    if (c.rest > 0.6) return;
    const h = c.half, mid = h.h * 0.42;
    c.hitCd = Math.max(0, c.hitCd - dt);
    c.vel.y -= TUNE.gravity * dt;
    if (c.wet) {   // afloat for a moment, wallowing, and then down she goes
      c.wetT += dt; const down = -0.55 - Math.max(0, c.wetT - 1.1) * 1.3; c.vel.y += (TUNE.gravity + (down - c.pos.y) * 16 - c.vel.y * 5) * dt;
      if (c.wetT < 1.1 && c.pos.y < -1.5) c.vel.y = Math.max(c.vel.y, (-1.5 - c.pos.y) * 5);   // the water stops the plunge
      const k = Math.exp(-1.8 * dt); c.vel.x *= k; c.vel.z *= k; c.w.multiplyScalar(Math.exp(-2.2 * dt)); c.w.x += Math.sin(c.wetT * 3) * 0.5 * dt;
    }
    const spin = c.w.length(); if (spin > 11) c.w.multiplyScalar(11 / spin);
    // Turn about the middle of the body, not its floor.
    v1.set(0, mid, 0).applyQuaternion(c.quat); const mx = c.pos.x + v1.x + c.vel.x * dt, my = c.pos.y + v1.y + c.vel.y * dt, mz = c.pos.z + v1.z + c.vel.z * dt;
    if (spin > 1e-4) { q1.setFromAxisAngle(v2.copy(c.w).normalize(), Math.min(spin, 11) * dt); c.quat.premultiply(q1).normalize(); }
    let lift = 0, outX = 0, outZ = 0, touch = 0, worst = 0;
    for (let i = 0; i < 8; i++) {
      const roof = i > 3; r1.set((i & 1 ? 1 : -1) * h.w * (roof ? 0.72 : 1), (roof ? h.h : 0.08) - mid, (i & 2 ? 1 : -1) * h.l * (roof ? 0.45 : 1)).applyQuaternion(c.quat);
      const x = mx + r1.x, y = my + r1.y, z = mz + r1.z, wall = World.sdf(x, z), pen = wall > 1.5 ? -1 : World.h(x, z) - y;   // behind the wall the hillside is not the floor
      if (pen > 0) {
        touch++; if (pen < 1.4) lift = Math.max(lift, pen);
        World.normal(x, z, n1); if (n1.y < 0.75) n1.set(0, 1, 0);
        worst = Math.max(worst, bounce(c, r1, n1, 0.3, roof ? 0.5 : 0.34));
      }
      if (wall > 0) {
        World.wallDir(x, z, dir); if (wall > Math.hypot(outX, outZ)) { outX = dir.x * wall; outZ = dir.z * wall; }
        n1.set(-dir.x, 0, -dir.z); worst = Math.max(worst, bounce(c, r1, n1, 0.35, 0.3));
      }
    }
    v1.set(0, mid, 0).applyQuaternion(c.quat);
    c.pos.set(mx - v1.x - outX, my - v1.y + lift * 0.6, mz - v1.z - outZ);
    const floor = World.h(c.pos.x, c.pos.z) - mid; if (c.pos.y < floor && c.pos.y > -1) { c.pos.y = floor; c.vel.y = Math.max(0, c.vel.y); }
    c.grounded = touch > 0; if (touch) { const d = Math.exp(-0.9 * dt); c.w.multiplyScalar(d); c.vel.x *= Math.exp(-0.25 * dt); c.vel.z *= Math.exp(-0.25 * dt); }
    if (worst > 5 && c.hitCd <= 0) { c.hitCd = 0.12; bus.emit('impact', { car: c, other: null, kind: 'ground', pos: c.pos, dir: n1.set(0, 1, 0), speed: worst }); }
    // Settle once it has almost stopped.
    if (touch > 1 && c.vel.lengthSq() < 0.6 && c.w.lengthSq() < 0.25) c.rest += dt; else c.rest = 0;
    if (c.pos.y < -1.2) { if (c.pos.y < World.SEA) { c.pos.y = World.SEA; c.rest = 1; } if (P.onWater) P.onWater(c); }
    c.speed = Math.hypot(c.vel.x, c.vel.z); c.yaw = Math.atan2(2 * (c.quat.x * c.quat.z + c.quat.w * c.quat.y), 1 - 2 * (c.quat.x * c.quat.x + c.quat.y * c.quat.y));
  }

  // ---- car against car ---------------------------------------------------------------------------------------
  const ax = [[0, 0], [0, 0], [0, 0], [0, 0]], hit = { x: 0, z: 0, d: 0 };
  // Overlap of two upright boxes. Fills `hit` with the direction from a to b and the depth.
  function boxes(a, b) {
    const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z, as = Math.sin(a.yaw), ac = Math.cos(a.yaw), bs = Math.sin(b.yaw), bc = Math.cos(b.yaw);
    ax[0][0] = as; ax[0][1] = ac; ax[1][0] = ac; ax[1][1] = -as; ax[2][0] = bs; ax[2][1] = bc; ax[3][0] = bc; ax[3][1] = -bs;
    hit.d = 1e9;
    for (const [nx, nz] of ax) {
      const ra = Math.abs(nx * as + nz * ac) * a.half.l + Math.abs(nx * ac - nz * as) * a.half.w, rb = Math.abs(nx * bs + nz * bc) * b.half.l + Math.abs(nx * bc - nz * bs) * b.half.w, d = dx * nx + dz * nz, o = ra + rb - Math.abs(d);
      if (o <= 0) return false;
      if (o < hit.d) { hit.d = o; const s = d < 0 ? -1 : 1; hit.x = nx * s; hit.z = nz * s; }
    }
    return true;
  }

  const mass = c => c.spec.mass, pt = new V();
  function pair(a, b) {
    const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z, reach = a.half.l + b.half.l + 0.6;
    if (dx * dx + dz * dz > reach * reach || Math.abs(a.pos.y - b.pos.y) > Math.max(a.half.h, b.half.h) * 0.9) return;
    if (a.ghost > 0 && b.kind !== 'traffic' || b.ghost > 0 && a.kind !== 'traffic') return;   // just back on the road: racers pass through
    if (!boxes(a, b)) return;
    const nx = hit.x, nz = hit.z, ma = mass(a), mb = mass(b), im = 1 / ma + 1 / mb, sa = 1 / ma / im, sb = 1 / mb / im;
    a.pos.x -= nx * hit.d * sa; a.pos.z -= nz * hit.d * sa; b.pos.x += nx * hit.d * sb; b.pos.z += nz * hit.d * sb;
    if (a.rest) a.rest = 0; if (b.rest) b.rest = 0;
    const closing = (a.vel.x - b.vel.x) * nx + (a.vel.z - b.vel.z) * nz; if (closing <= 0) return;
    // Contact point: from a's middle toward b, at its edge.
    const t = a.half.l + a.half.w; pt.set(a.pos.x + clamp(dx * 0.5, -t, t), Math.max(a.pos.y, b.pos.y) + 0.5, a.pos.z + clamp(dz * 0.5, -t, t));
    const keep = P.onContact ? P.onContact(a, b, nx, nz, closing, pt) : 1;   // rules may wreck, shove and scale the push
    const j = closing * 1.2 / im * (keep === undefined ? 1 : keep);
    for (const [c, s, m] of [[a, -1, ma], [b, 1, mb]]) {
      const jx = nx * j * s / m, jz = nz * j * s / m, rx = pt.x - c.pos.x, rz = pt.z - c.pos.z;
      if (c.loose) { r1.set(rx, -0.25, rz); push(c, r1, jx, Math.abs(j) / m * 0.22, jz); }
      else { c.vel.x += jx; c.vel.z += jz; c.kick += clamp((rz * jx - rx * jz) / (inertia(c) * 2.4), -2.2, 2.2); }
    }
  }

  P.step = dt => {
    const cars = G.cars, traf = G.traffic;
    for (const c of cars) { c.prevPos.copy(c.pos); c.prevQuat.copy(c.quat); if (c.loose) tumble(c, dt); else drive(c, dt); }
    for (const t of traf) { t.prevPos.copy(t.pos); t.prevQuat.copy(t.quat); if (t.loose) tumble(t, dt); }
    for (let i = 0; i < cars.length; i++) {
      for (let j = i + 1; j < cars.length; j++) pair(cars[i], cars[j]);
      for (const t of traf) pair(cars[i], t);
    }
    // Loose traffic knocks the rest about, which is what makes a pile-up.
    for (let i = 0; i < traf.length; i++) for (let j = i + 1; j < traf.length; j++) if ((traf[i].loose || traf[j].loose) && !(traf[i].rest > 0.6 && traf[j].rest > 0.6)) pair(traf[i], traf[j]);
  };

  P.orient = orient; P.level = level; P.push = push; P.inertia = inertia;
  return P;
})();
