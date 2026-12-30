'use strict';
// One fixed step of the whole simulation, in order. main.js calls it from the screen loop, the bot tests call it directly.

const Sim = {
  step() {
    const dt = Physics.DT, p = G.player; if (!p) return;
    G.time += dt;
    const hold = G.state === 'countdown' || G.state === 'menu', k = p.ctl, i = G.input;
    if (!Sim.auto) { k.steer = i.steer; k.throttle = i.throttle; k.brake = i.brake; k.surge = i.surge; k.slide = i.slide; }
    else Sim.auto(p, dt);
    Rivals.step(dt);
    if (hold || G.state === 'results') for (const c of G.cars) { const t = c.ctl; if (hold || c === p) { c.revs = t.throttle; t.throttle = 0; t.steer = hold ? 0 : t.steer; t.surge = t.slide = false; t.brake = c.speed > 0.5 ? 1 : 0; } }
    Traffic.step(dt); Rules.step(dt); Physics.step(dt);
    if (hold) for (const c of G.cars) c.rpm = lerp(0.15, 0.85, c.revs || 0);
  },
  auto: null,
};
