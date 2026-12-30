'use strict';
// The player's money, points, cars and upgrades. Cash changes only through Career.add, so every pound has a reason.
// The simulation never asks what was bought: it gets a finished spec from Career.spec.

const Career = (() => {
  const C = {}, PARTS = Object.keys(UPGRADES), START = 'kittiwake';
  const own = id => G.career.owned[id], stock = id => ({ paint: CARS[id].paints[0], finish: 'gloss', second: '#23262b', livery: 0, rims: 0, rimPaint: '#a9adb0', wing: 0, kit: 0, hood: 0, tint: 0 });
  C.stock = stock;
  C.fresh = () => ({ cash: ECONOMY.start, points: 0, car: START, owned: { [START]: { up: {}, look: stock(START) } }, results: {}, wins: {} });

  // Take a saved career apart and keep only what makes sense, so a damaged save cannot break the game.
  C.load = s => {
    const c = G.career = C.fresh(); if (!s || typeof s !== 'object') return;
    if (Number.isFinite(s.cash)) c.cash = Math.round(s.cash); if (Number.isFinite(s.points)) c.points = Math.max(0, Math.round(s.points));
    const got = {}; for (const id in s.owned || {}) if (Object.hasOwn(CARS, id)) {
      const o = s.owned[id] || {}, up = {}, look = stock(id); for (const p of PARTS) up[p] = clamp((o.up || {})[p] | 0, 0, 3);
      for (const k in look) { const v = (o.look || {})[k]; if (typeof v === typeof look[k] && (typeof v !== 'string' || (k === 'finish' ? Object.hasOwn(LOOKS.finish, v) : /^#[0-9a-f]{6}$/i.test(v)))) look[k] = typeof v === 'number' ? clamp(v | 0, 0, LOOKS[k].length - 1) : v; }
      got[id] = { up, look };
    }
    if (Object.keys(got).length) { c.owned = got; if (!got[c.car]) c.car = Object.keys(got)[0]; }   // the starter comes free only with an empty garage
    if (typeof s.car === 'string' && Object.hasOwn(c.owned, s.car)) c.car = s.car;
    for (const k of CIRCUITS) { const v = (s.results || {})[k.id]; if (v >= 1 && v <= 10) c.results[k.id] = v | 0; }
    for (const l of LADDER) { const v = (s.wins || {})[l.id]; if (v > 0) c.wins[l.id] = Math.min(999, v | 0); }
  };

  C.add = (amount, why) => { amount = Math.round(amount); if (!amount) return; G.career.cash += amount; bus.emit('cash', { amount, total: G.career.cash, why }); };
  C.score = n => { G.career.points = Math.max(0, G.career.points + n); };
  C.tier = () => { let t = 1; ECONOMY.tiers.forEach((p, i) => { if (G.career.points >= p) t = i + 1; }); return t; };

  // The ladder: `rung` is the rival to beat now (undefined at the top); `locked` is who still keeps a car from the dealer.
  const beaten = l => (G.career.wins[l.id] | 0) >= l.wins;
  C.rung = () => LADDER.find(l => !beaten(l));
  C.locked = id => { const l = LADDER.find(o => o.opens === id); return l && !beaten(l) && !own(id) ? { rival: RIVALS.find(r => r.id === l.id).name, wins: G.career.wins[l.id] | 0, need: l.wins } : null; };
  C.beat = id => { const l = LADDER.find(o => o.id === id), was = beaten(l); G.career.wins[id] = (G.career.wins[id] | 0) + 1; return !was && beaten(l) ? l.opens : null; };   // the car this win unlocked, if any

  C.price = id => CARS[id].price;
  // Parts for a dear car cost more, but not in proportion: the square root keeps a cheap car cheap to run.
  C.upgradePrice = (id, part) => { const n = own(id) ? own(id).up[part] | 0 : 0; return n >= 3 ? null : Math.round(UPGRADES[part].price[n] * clamp(Math.sqrt(CARS[id].price / 27500), 0.75, 3.2) / 50) * 50; };
  C.lookPrice = (id, slot, value) => { const l = LOOKS[slot], p = Array.isArray(l) ? l[value] && l[value].price : slot === 'finish' ? l[value] && l[value].price : LOOKS.colour[slot]; return Math.round((p || 0) * clamp(Math.sqrt(CARS[id].price / 27500), 0.75, 2.5) / 10) * 10; };
  const pay = (n, why) => { if (G.career.cash < n) return false; C.add(-n, why); return true; };

  C.buy = id => { if (own(id) || !CARS[id] || C.locked(id) || !pay(C.price(id), 'car')) return false; G.career.owned[id] = { up: {}, look: stock(id) }; G.career.car = id; return true; };
  C.sell = id => { if (!own(id) || Object.keys(G.career.owned).length < 2) return false; C.add(C.worth(id), 'sale'); delete G.career.owned[id]; if (G.career.car === id) G.career.car = Object.keys(G.career.owned)[0]; return true; };
  // 60% of the car and 40% of the parts on it.
  C.worth = id => { let n = CARS[id].price * 0.6; const k = clamp(Math.sqrt(CARS[id].price / 27500), 0.75, 3.2); for (const p of PARTS) for (let i = 0; i < (own(id).up[p] | 0); i++) n += UPGRADES[p].price[i] * k * 0.4; return Math.round(n / 50) * 50; };
  C.upgrade = (id, part) => { const n = own(id) && C.upgradePrice(id, part); if (!n || !pay(n, 'part')) return false; own(id).up[part] = (own(id).up[part] | 0) + 1; return true; };
  C.style = (id, slot, value) => { const o = own(id); if (!o || o.look[slot] === value) return false; if (!pay(C.lookPrice(id, slot, value), 'style')) return false; o.look[slot] = value; return true; };

  // A car with parts fitted. `up` may be given for racers, whose cars are tuned to the circuit.
  C.spec = (id, up = own(id) ? own(id).up : {}) => { const s = Object.assign({}, CARS[id]); for (const p of PARTS) for (const k in UPGRADES[p].gives) s[k] *= 1 + UPGRADES[p].gives[k] * (up[p] | 0); return s; };

  // Prize for a place, from the circuit's purse.
  C.prize = (circuit, place) => Math.round(circuit.purse * ECONOMY.split[clamp(place, 1, 10) - 1] / 10) * 10;
  G.career = C.fresh();
  return C;
})();
