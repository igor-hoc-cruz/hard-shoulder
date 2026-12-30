'use strict';
// Input, the screen loop, saving, and the actions the menus call. `HS` at the bottom drives the game for tests.

const Game = (() => {
  const KEY = 'hard-shoulder', keys = {}, i = G.input; let last = 0, acc = 0, fpsT = 0, fpsN = 0, saveT = 0, was = [], padNav = 0, manual = false, quality;

  // ---- saving ------------------------------------------------------------------------------------------------
  G.found = { snitch: new Set(), board: new Set(), gate: new Set() }; G.records = {};
  function load() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) G.settings.camFx = 0.25;   // until the player says otherwise
    try {
      const s = JSON.parse(localStorage.getItem(KEY)) || {}, d = G.settings, v = s.settings || {};
      // Take only what has the right type, and keep the sliders in range: a damaged save must not break the picture.
      for (const k in d) if (typeof v[k] === typeof d[k] && v[k] === v[k]) d[k] = typeof d[k] === 'number' ? clamp(v[k], 0, 1) : v[k];
      for (const e of EVENTS) { const r = (s.records || {})[e.id]; if (r && typeof r.best === 'number') G.records[e.id] = { best: r.best, medal: ['gold', 'silver', 'bronze'].includes(r.medal) ? r.medal : null }; }
      for (const k in G.found) { const l = (s.found || {})[k]; if (Array.isArray(l)) for (const id of l) if (typeof id === 'string') G.found[k].add(id); }
      Career.load(s.career);
    } catch (e) { /* no storage, or an unreadable save: start fresh */ }
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify({ settings: G.settings, records: G.records, career: G.career, found: { snitch: [...G.found.snitch], board: [...G.found.board], gate: [...G.found.gate] } })); } catch (e) { /* private window: play on without saving */ } }
  addEventListener('storage', e => { if (e.key === KEY) load(); });   // another tab saved: carry on from there, do not overwrite it
  bus.on('results', save); bus.on('cash', () => { clearTimeout(saveT); saveT = setTimeout(save, 400); });   // a loss counts even if you close the page
  bus.on('smash', e => { if (e.first) save(); });

  // ---- actions -----------------------------------------------------------------------------------------------
  const unpause = () => { G.paused = false; acc = 0; last = 0; };   // keys still held go on working; letting go is heard in menus too
  const A = {
    start(id) { unpause(); Rules.start(id); }, free() { unpause(); Rules.free(); }, restart() { unpause(); Rules.again(); },
    pause() { if (!/free|event|countdown/.test(G.state) || G.paused) return; G.paused = true; bus.emit('state', { state: G.state, paused: true }); },
    resume() { if (!G.paused) return; unpause(); bus.emit('state', { state: G.state, paused: false }); },
    menu() { unpause(); G.preview = null; Rules.show(); },
    // A marker was accepted: race there, or roll into the garage. Either way you come back out where you stood.
    accept(spot) {
      if (!spot || (spot.kind === 'circuit' && CIRCUITS.find(c => c.id === spot.ref).tier > Career.tier())) return false;
      G.home = { x: spot.x, z: spot.z, yaw: spot.yaw }; if (spot.kind === 'garage') { unpause(); Rules.show(); Hud.show('garage'); } else A.start(spot.ref); return true;
    },
    // Show a car in the garage without owning or paying for anything. null: back to your own.
    preview(car, look) {
      const p = G.player; G.preview = car ? { car, look } : null; if (G.state !== 'menu') return;
      const id = car || G.career.car, l = look || (G.career.owned[id] || {}).look || Career.stock(id);
      if (p.specId !== id) Rules.show(true); else { p.look = l; if (p.model) p.model.setLook(l); }
    },
    // Replay controls, shared by keys, buttons and controller.
    replay(act, i) {
      if (act === 'play') return Replay.play(i); if (!Replay.on) return false;
      if (act === 'stop') { Replay.stop(); for (const k in keys) keys[k] = false; acc = 0; } else if (act === 'pause') { if (Replay.t >= Replay.len - 0.01) Replay.rewind(); else Replay.paused = !Replay.paused; } else if (act === 'rewind') Replay.rewind(); else if (act === 'next') Replay.focus(1); else if (act === 'save') { const ok = Replay.save(); bus.emit('clipsaved', { ok }); return ok; }
      return true;
    },
    saved() { save(); if (G.state === 'menu') A.preview(G.preview && G.preview.car, G.preview && G.preview.look); },
    guide(id) { G.guide = id; bus.emit('guide', { spot: World.spots.find(s => s.id === id) || null }); },
    apply() { save(); Sound.apply(); if (G.settings.quality !== quality) { quality = G.settings.quality; City.setQuality(quality); View.size(); } },
    save, keeps() { try { localStorage.setItem(KEY + '-test', '1'); localStorage.removeItem(KEY + '-test'); return true; } catch (e) { return false; } },
  };

  // ---- input -------------------------------------------------------------------------------------------------
  const driving = () => !G.paused && !Replay.on && /free|event|countdown/.test(G.state);
  addEventListener('keydown', e => {
    if (Replay.on) {
      const act = { Escape: 'stop', Space: 'pause', KeyS: 'save', KeyR: 'rewind', Tab: 'next' }[e.code]; if (act && !(act === 'pause' && e.target.tagName === 'BUTTON')) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) A.replay(act); }
      keys[e.code] = true; if (/^Arrow/.test(e.code)) { e.preventDefault(); e.stopImmediatePropagation(); } return;
    }
    Sound.init(); if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && !driving()) return;
    if (driving() && /^(Arrow|Space)/.test(e.code)) e.preventDefault();
    keys[e.code] = true; if (e.repeat) return; G.onPad = false;
    if (!driving()) return;
    if (e.code === 'KeyP' || e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); A.pause(); }
    else if (e.code === 'KeyR') Rules.reset(); else if (e.code === 'Enter' && Rules.spot) A.accept(Rules.spot); else if (e.code === 'Space' || e.code === 'Enter') Rules.skip();
  }, true);
  addEventListener('keyup', e => { keys[e.code] = false; }); addEventListener('pointerdown', () => Sound.init());
  addEventListener('gamepaddisconnected', () => { if (G.onPad && !manual) A.pause(); });
  addEventListener('blur', () => { for (const k in keys) keys[k] = false; if (!manual && !Replay.on) A.pause(); });

  // Standard controllers (Xbox layout). In menus the stick and d-pad move the focus.
  function pad(rdt) {
    const g = Array.from(navigator.getGamepads ? navigator.getGamepads() : []).find(p => p && p.connected && p.mapping === 'standard'); if (!g) return null;
    const down = n => !!(g.buttons[n] && g.buttons[n].pressed), hit = n => down(n) && !was[n], x = g.axes[0] || 0, y = g.axes[1] || 0; let out = null;
    if (g.buttons.some(b => b.pressed)) { Sound.init(); G.onPad = true; }
    if (Replay.on) { const turn = Math.abs(x) > 0.15 ? x : 0, far = Math.abs(y) > 0.15 ? y : 0; Replay.orbit += turn * rdt * 2; Replay.zoom = clamp(Replay.zoom + far * rdt, 0.5, 2.4); if (hit(0)) A.replay('pause'); if (hit(1)) A.replay('stop'); if (hit(2)) A.replay('save'); if (hit(3)) A.replay('next'); }
    else if (driving()) {
      if (hit(9)) A.pause(); if (hit(8)) Rules.reset(); if (hit(0) && Rules.spot && !(g.buttons[7] && g.buttons[7].value > 0.1)) {   // on the throttle, A is surge
        A.accept(Rules.spot); was = g.buttons.map(b => b.pressed); return null; } if (hit(0) || hit(2)) Rules.skip();
      const dz = Math.abs(x) < 0.12 ? 0 : (Math.abs(x) - 0.12) / 0.88 * Math.sign(x), val = n => (g.buttons[n] ? g.buttons[n].value : 0);
      out = { steer: Math.sign(dz) * Math.pow(Math.abs(dz), 1.35), throttle: val(7), brake: val(6), surge: down(0), slide: down(2) || down(1), back: down(3) };
    } else {
      padNav -= rdt; const way = hit(12) ? 'up' : hit(13) ? 'down' : hit(14) ? 'left' : hit(15) ? 'right' : padNav <= 0 ? (y < -0.55 ? 'up' : y > 0.55 ? 'down' : x < -0.55 ? 'left' : x > 0.55 ? 'right' : '') : '';
      if (way) { padNav = 0.22; Hud.nav(way); } else if (Math.abs(x) < 0.4 && Math.abs(y) < 0.4) padNav = 0;
      if (hit(0)) Hud.nav('ok'); if (hit(1) || (hit(9) && G.paused)) Hud.nav('back');
    }
    was = g.buttons.map(b => b.pressed); return out;
  }
  function read(rdt) {
    if (Replay.on) { pad(rdt); Replay.orbit += ((keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0)) * rdt * 1.8; Replay.zoom = clamp(Replay.zoom + ((keys.ArrowDown ? 1 : 0) - (keys.ArrowUp ? 1 : 0)) * rdt, 0.5, 2.4); return; }
    const k = (a, b) => (keys[a] || keys[b] ? 1 : 0), p = pad(rdt), s = k('KeyD', 'ArrowRight') - k('KeyA', 'ArrowLeft');
    i.steer = clamp(s + (p ? p.steer : 0), -1, 1); i.throttle = Math.max(k('KeyW', 'ArrowUp'), p ? p.throttle : 0); i.brake = Math.max(k('KeyS', 'ArrowDown'), p ? p.brake : 0);
    i.surge = !!(k('ShiftLeft', 'ShiftRight') || keys.KeyE || (p && p.surge)); i.slide = !!(keys.Space || (p && p.slide)); i.back = !!(keys.KeyC || (p && p.back));
  }

  // ---- loop --------------------------------------------------------------------------------------------------
  function advance(rdt) {
    let sdt = 0;
    if (Replay.on) { sdt = Replay.step(rdt); View.alpha = 1; View.draw(rdt, sdt); Hud.update(rdt); Sound.update(rdt); return sdt; }
    if (!G.paused) {
      Rules.frame(rdt); acc += rdt * G.timeScale; let n = 0;
      while (acc >= Physics.DT && n++ < 14) { acc -= Physics.DT; sdt += Physics.DT; Sim.step(); } if (n >= 14) acc = 0;
      Replay.sample(); View.alpha = acc / Physics.DT;
    }
    View.draw(G.paused ? 0 : rdt, G.paused ? 0 : rdt * G.timeScale); Hud.update(rdt); Sound.update(rdt); return sdt;
  }
  function frame(t) {
    requestAnimationFrame(frame); if (manual) return;
    const raw = last ? (t - last) / 1000 : 1 / 60; last = t; const rdt = Math.min(raw, 0.1);   // true speed down to 10 pictures a second
    read(rdt); advance(rdt);
    fpsT += raw; fpsN++; if (fpsT >= 0.5) { G.fps = fpsN / fpsT; if (document.hasFocus() && raw < 1) View.guard(G.fps);   // a window in the background is slowed by the browser, not by the game
      fpsT = fpsN = 0; }
  }

  async function boot() {
    load(); quality = G.settings.quality; Hud.init(); View.init(document.getElementById('view')); Rules.show(); Hud.show('menu'); requestAnimationFrame(frame); A.ready = true;
  }
  A.advance = rdt => { read(rdt); return advance(rdt); }; A.keys = keys; A.setManual = v => { manual = v; last = 0; };
  A.boot = boot;
  return A;
})();

// Test hook. HS.run(5) plays five seconds without the screen clock; HS.auto(true) lets the pilot drive.
const HS = {
  G, World, Rules, Physics, View, Game, Career, Replay,
  manual: v => Game.setManual(v !== false),
  run(sec, fps = 60) { Game.setManual(true); for (let n = Math.round(sec * fps); n > 0; n--) Game.advance(1 / fps); return HS.state(); },
  // Simulate without drawing, then draw once.
  skip(sec) { Game.setManual(true); for (let n = sec * 120; n > 0; n--) { Rules.frame(Physics.DT / Math.max(0.05, G.timeScale)); Sim.step(); } View.alpha = 1; Game.advance(0.0001); return HS.state(); },
  auto(on = true) { Pilot.forget(); Sim.auto = on ? Pilot.drive : null; },
  key(code, down = true) { dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code })); },
  teleport(x, z, yaw, speed = 0) { Physics.place(G.player, x, z, yaw, speed); View.C.yaw = yaw; },
  spawn(type = 'saloon', ahead = 40) { const q = World.nearest(G.player.pos.x, G.player.pos.z, e => e.lanes); return Traffic.spawn(q.e, 1, 0, clamp(q.s + ahead, 0, q.e.len)); },
  crash(how = 'wall', by) { return Rules.wreck(G.player, how, by || null, null, 45); },
  scrap(n = 1) { const c = G.cars[n]; return c && Rules.wreck(c, 'wall', G.player, null, 45); },
  state() { const p = G.player, e = G.event; return { state: G.state, paused: G.paused, t: +G.time.toFixed(1), kmh: Math.round(p.speed * 3.6), pos: [p.pos.x, p.pos.y, p.pos.z].map(v => +v.toFixed(1)), nerve: Math.round(p.nerve), max: p.nerveMax, wrecked: p.wrecked, traffic: G.traffic.length, fov: +View.C.fov.toFixed(1), draws: View.info.calls, tris: View.info.tris, fps: G.fps && +G.fps.toFixed(1), event: e && { place: e.place, left: e.left, count: e.count, score: e.score, dist: e.dist, result: e.result } }; },
};
Game.boot();
