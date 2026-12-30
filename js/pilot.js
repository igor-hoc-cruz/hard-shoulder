'use strict';
// Autopilot for the player's car: used by the bot tests and by the menu's background drive. It borrows a rival's brain.

const Pilot = (() => {
  let brain = null, car = null, ev = null;
  return {
    drive(p, dt) {
      const e = G.event;
      if (car !== p || ev !== e) {
        car = p; ev = e; p.def = { skill: 0.98, temper: 0.9, nerve: 0.9 };
        const r = Rivals.make({ car: p.specId, name: 'pilot', skill: 0.98, temper: 0.9, nerve: 0.9, paint: 0 }); p.ai = brain = r.ai; brain.loop = !e || e.type !== 'race';
        if (e && e.type === 'circuit') Rivals.circuit(p, e.loop); else {
        const q = World.nearest(p.pos.x, p.pos.z, o => o.lanes > 0), f = World.at(q.e, q.s), d = Math.cos(angleTo(p.yaw, Math.atan2(f.tx, f.tz))) >= 0 ? 1 : -1;
        let legs = Rivals.wander(q.e, d, 2600);
        if (e && e.type === 'race') { Rivals.plan(p, q.e, d, e.stops.slice(p.stop).map(s => s.node)); legs = null; }
        else if (e && e.type === 'pileup') { legs = [{ e: q.e, dir: d }, ...World.route(d > 0 ? q.e.b : q.e.a, e.def.target)]; brain.loop = false; }
        if (legs) { Rivals.follow(p, legs, 0); Rivals.rejoin(p); } }
      }
      p.kind = 'rival'; Rivals.step(dt, p); p.kind = 'player'; p.power = 1;
      if (e && e.type === 'tally' && !p.wrecked) { brain.cool = Math.min(brain.cool, 0.6); if (p.ai.prey && p.ai.attack > 0) p.ctl.surge = p.nerve > 3; }   // keeps hunting
      if (e && e.type === 'pileup') { let at = e.at, b = 110; for (const t of G.traffic) { const d = Math.hypot(t.pos.x - p.pos.x, t.pos.z - p.pos.z); if (d < b && Math.hypot(t.pos.x - e.at.x, t.pos.z - e.at.z) < 70 && Math.abs(angleTo(p.yaw, Math.atan2(t.pos.x - p.pos.x, t.pos.z - p.pos.z))) < 0.7) { b = d; at = t.pos; } } if (!p.wrecked && Math.hypot(e.at.x - p.pos.x, e.at.z - p.pos.z) < 130) p.ctl.steer = clamp(-3 * angleTo(p.yaw, Math.atan2(at.x - p.pos.x, at.z - p.pos.z)), -1, 1); p.ctl.surge = true; p.ctl.throttle = 1; p.ctl.brake = 0; }
    },
    forget() { car = null; },
  };
})();
