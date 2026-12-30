'use strict';
// Everything flat on the glass: the driving HUD, the minimap and the menus. Reads G, listens to the bus, and calls Game for actions.
// Hud.update(dt) runs every frame with real (not slowed) seconds, and touches the page only when a shown value changes.

const Hud = (() => {
  const $ = id => document.getElementById(id);
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  // ---- small writers that skip work when nothing changed -------------------------------------------------------
  const text = (el, v) => { v = String(v); if (el._text !== v) { el._text = v; el.textContent = v; } };
  const flag = (el, name, on) => { on = !!on; const k = '_is_' + name; if (el[k] !== on) { el[k] = on; el.classList.toggle(name, on); } };
  const show = (el, on) => { if (el.hidden === !!on) el.hidden = !on; };
  const slide = (el, f) => { const v = Math.round((clamp(f || 0, 0, 1) - 1) * 1010) / 10; if (el._slide !== v) { el._slide = v; el.style.transform = `translateX(${v}%)`; } };
  const make = (tag, cls, txt) => { const el = document.createElement(tag); if (cls) el.className = cls; if (txt !== undefined) el.textContent = txt; return el; };
  const replay = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };

  const suffix = n => { const t = n % 100; return t > 10 && t < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'; };
  const ordinal = n => n + suffix(n);
  const metres = d => (d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.max(0, Math.round(d / 10) * 10) + ' m');
  const number = n => Math.round(n || 0).toLocaleString('en-GB');
  const time = s => { s = Math.max(0, Math.ceil(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const short = n => (n >= 1e6 ? n / 1e6 + 'M' : n >= 1000 ? n / 1000 + 'k' : String(n));
  const money = n => (n < 0 ? '\u2212£' : '£') + number(Math.abs(n)), gain = n => (n > 0 ? '+' : '') + money(n);
  const many = (n, word) => number(n) + ' ' + word + (n === 1 ? '' : 's'), times = n => (n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times');
  const placed = ev => !!ev && (ev.type === 'race' || ev.type === 'circuit');      // an event decided by who comes first
  const lap = s => Math.floor(s / 60) + ':' + (s % 60).toFixed(2).padStart(5, '0');
  const target = (type, n) => (type === 'race' ? ordinal(n) : type === 'pileup' ? '£' + short(n) : String(n));

  const MEDALS = ['gold', 'silver', 'bronze'];
  const HOW = { wall: 'Walled', traffic: 'Into traffic', shunt: 'Shunted', rival: 'Taken out', water: 'In the sea', land: 'Bad landing' };
  const RISK = { shave: 'Shave', oncoming: 'Wrong way', slide: 'Slide', air: 'Air', draft: 'Draft', shunt: 'Shunt' };
  const HELD = { oncoming: 1, slide: 1, air: 1, draft: 1 };          // risks that go on for a while: counted in seconds, not times

  const el = {};
  let shownFor, driving = false, screen = null, parent = 'main', sinceSlow = 1, sinceStreet = 1, openedAt = 0;

  // ==== places in the city ========================================================================================
  // Markers are World.spots; `ref` is the id of a circuit or a timed event. G.guide is the marker chosen on the Events page.
  let offer = null;
  const marks = () => World.spots || [];
  const about = o => (o.kind === 'circuit' ? CIRCUITS : EVENTS).find(d => d.id === o.ref);
  const goalSpot = () => (G.guide ? marks().find(o => o.id === G.guide) : null);
  const shut = o => { const c = o.kind === 'circuit' && about(o); return !!c && c.tier > Career.tier(); };

  // The road a circuit follows, worked out from the map so it can be shown without closing the streets.
  const loops = {};
  function loopOf(c) {
    if (loops[c.id]) return loops[c.id];
    const pts = [], legs = []; let len = 0;
    c.nodes.forEach((a, i) => {
      const b = c.nodes[(i + 1) % c.nodes.length], e = World.edges.find(o => (o.a === a && o.b === b) || (o.a === b && o.b === a)); if (!e) return;
      const dir = e.a === a ? 1 : -1; legs.push({ e, dir }); len += e.len;
      for (let n = 0, j = dir > 0 ? 0 : e.n - 1; n < e.n; n++, j += dir) pts.push([e.x[j], e.z[j]]);
    });
    if (!pts.length) return null;
    const xs = pts.map(q => q[0]), zs = pts.map(q => q[1]), x0 = Math.min(...xs), z0 = Math.min(...zs), w = Math.max(...xs) - x0, h = Math.max(...zs) - z0, d = 'M' + pts.map(q => q.map(Math.round).join(' ')).join('L') + 'Z';
    const { e, dir } = legs[0], at = Math.min(130, e.len / 2), q = World.at(e, dir > 0 ? at : e.len - at, 0, {});      // the start line, as in rules.js
    return loops[c.id] = { legs, len, d, x0, z0, w, h, start: [q.x, q.z], out: Math.atan2(q.tz * dir, q.tx * dir) };
  }
  // The outline, sized to a box about twice as wide as it is high, whatever shape the circuit is.
  function loopArt(c) {
    const l = loopOf(c); if (!l) return '';
    const k = Math.max(l.w, l.h * 1.9) / 100, [x, z] = l.start, nx = -Math.sin(l.out) * 6 * k, nz = Math.cos(l.out) * 6 * k, art = make('div', 'loop');
    art.innerHTML = `<svg viewBox="${l.x0 - 7 * k} ${l.z0 - 7 * k} ${l.w + 14 * k} ${l.h + 14 * k}" role="img" aria-label="Map of the circuit"><path d="${l.d}" stroke-width="${3.4 * k}"/><path class="line" d="M${x - nx} ${z - nz}L${x + nx} ${z + nz}" stroke-width="${3 * k}"/></svg>`; return art;
  }

  // What a marker offers. The same sheet stands on the glass when you stop there and beside the list on the Events page.
  function sheet(box, o) {
    const c = about(o), add = (...n) => box.append(...n.filter(Boolean)); box.replaceChildren();
    if (o.kind === 'garage' || !c) return add(make('p', 'kind', 'Garage'), make('h3', '', 'Cars, parts and paint'), make('p', 'blurb', 'Buy, sell, tune and restyle your cars.'));
    if (o.kind === 'circuit') {
      const l = loopOf(c), place = G.career.results[c.id], purse = make('ol', 'prizes');
      MEDALS.forEach((m, i) => { const li = make('li'); li.append(make('span', 'dia ' + m, i + 1), money(Career.prize(c, i + 1))); purse.append(li); });
      return add(make('p', 'kind', 'Street circuit, tier ' + c.tier), make('h3', '', c.name), loopArt(c), make('p', 'facts', (l ? `${c.laps} laps of ${metres(l.len)}` : c.laps + ' laps') + ', 10 racers'), purse, make('p', 'best', place ? 'Your best: ' + ordinal(place) : 'You have not raced here yet'), make('p', 'blurb', c.blurb));
    }
    const rec = (G.records || {})[c.id], got = make('p', 'best', rec ? 'Your best: ' + best(c, rec.best) : 'You have not tried this yet'), row = make('ol', 'targets');
    if (rec && rec.medal) got.append(make('span', 'dia ' + rec.medal)); row.append(...targetRow(c.medal, c.type));
    add(make('p', 'kind', c.kind), make('h3', '', c.name), make('p', 'facts', c.type === 'race' ? `${many(c.stops.length, 'stop')}, ${c.rivals + 1} racers` : c.type === 'tally' ? time(c.time) + ' on the clock' : c.time + ' seconds of run-up'), row, got, make('p', 'blurb', c.blurb));
  }

  const needs = c => `Opens at ${many(ECONOMY.tiers[c.tier - 1], 'point')}. You have ${number(G.career.points)}.`;
  // main.js takes the press of Enter or A; the mouse comes through the button.
  function setOffer(o) {
    offer = o || null; show(el.offer, !!o); if (!o) return;
    const no = shut(o); sheet(el.offerSheet, o); show(el.offerGo, !no); show(el.offerNo, no);
    text(el.offerGo, 'Enter or A ' + (o.kind === 'garage' ? 'to go in' : o.kind === 'circuit' ? 'to race' : 'to start')); if (no) text(el.offerNo, needs(about(o)));
    if (G.guide === o.id) Game.guide(null);      // you are there
  }

  // ==== the way to the next stop ==================================================================================
  // way: { legs, dir, edge, s, left (metres to the stop by road), turn: { kind, side, d, name } }
  let way = null, low = 1e9, lastShort = 1e9, stray = false;
  const spot = {};
  function nodeAt(p) { let best = null, bd = 1e9; for (const id in World.nodes) { const n = World.nodes[id], d = Math.hypot(n.x - p.x, n.z - p.z); if (d < bd) { bd = d; best = id; } } return best; }
  // Unit heading at the start or end of an edge driven in the given direction.
  const heading = (e, dir, end) => { const i = (dir > 0) === end ? e.n - 1 : 0; return [e.tx[i] * dir, e.tz[i] * dir]; };

  function findWay() {
    const p = G.player, stop = stopNow(), n = p && stop && World.nearest(p.pos.x, p.pos.z);
    way = null; if (!n) { low = 1e9; stray = false; return; }
    const e = n.e, goal = nodeAt(stop), q = World.at(e, n.s, 0, spot), ahead = Math.sin(p.yaw) * q.tx + Math.cos(p.yaw) * q.tz >= 0 ? 1 : -1;
    let cost = 1e9, shortest = 1e9;
    for (const dir of [1, -1]) {
      const node = dir > 0 ? e.b : e.a, legs = World.route(node, goal);
      if ((!legs.length && node !== goal) || (legs[0] && legs[0].e === e)) continue;      // the second: that is the other direction, the long way
      const first = dir > 0 ? e.len - n.s : n.s, left = first + World.routeLen(legs), c = left + (dir === ahead ? 0 : 400);      // turning round at speed costs more than going round the block
      shortest = Math.min(shortest, left);
      if (c < cost) { cost = c; way = { legs, dir, edge: e, s: n.s, left, first, turn: null }; }
    }
    if (!way) return;
    if (way.dir !== ahead) way.turn = { kind: 'back', side: 1, d: 0, name: way.legs[0] ? way.legs[0].e.name : stop.name };
    let d = way.first, from = heading(e, way.dir, true);
    for (const leg of way.legs) {
      if (way.turn) break;
      const to = heading(leg.e, leg.dir, false), a = Math.atan2(from[0] * to[1] - from[1] * to[0], from[0] * to[0] + from[1] * to[1]), deg = Math.abs(a) * 57.3;
      if (deg > 25) way.turn = { kind: deg < 52 ? 'slight' : deg < 118 ? 'turn' : 'sharp', side: a > 0 ? 1 : -1, d, name: leg.e.name };
      d += leg.e.len; from = heading(leg.e, leg.dir, true);
    }
    if (!way.turn) way.turn = { kind: 'straight', side: 1, d: way.left, name: stop.name };
    way.line = routeLine(way);
    // Going the wrong way: the shortest road back has only grown, by more than 250 m (going round a block stays under that). Progress clears it.
    if (shortest < lastShort - 5 || low === 1e9) { low = shortest; stray = false; } else if (shortest > low + 250) stray = true;
    lastShort = shortest;
  }
  // On a closed circuit there is only one way round; driving against it for more than a second counts as lost.
  let against = 0;
  function checkCircuit(ev) {
    way = null; const p = G.player, l = ev.circuit && loopOf(ev.circuit), q = l && World.nearest(p.pos.x, p.pos.z, e => l.legs.some(o => o.e === e)); if (!q) { stray = false; return; }
    const t = World.at(q.e, q.s, 0, spot), dir = l.legs.find(o => o.e === q.e).dir; against = (p.vel.x * t.tx + p.vel.z * t.tz) * dir < -6 ? against + 1 : 0; stray = against > 2;
  }
  function routeLine(w) {
    const path = new Path2D(), add = (e, i, dir) => { for (; i >= 0 && i < e.n; i += dir) path.lineTo(e.x[i], e.z[i]); };
    add(w.edge, clamp(Math.round(w.s / w.edge.step), 0, w.edge.n - 1), w.dir);
    for (const l of w.legs) add(l.e, l.dir > 0 ? 0 : l.e.n - 1, l.dir);
    return path;
  }

  function drawTurn(dt) {
    show(el.turn, way && !offer && !G.player.wrecked); if (!way) return;
    const t = way.turn, p = G.player; t.d = Math.max(0, t.d - Math.abs(p.speed || 0) * dt);
    if (el.turnUse._kind !== t.kind) { el.turnUse._kind = t.kind; el.turnUse.setAttribute('href', '#t-' + t.kind); }
    flag(el.turnArrow, 'left', t.side < 0);
    text(el.turnDist, t.kind === 'back' ? 'Turn back' : t.d < 15 ? 'Now' : metres(t.d)); text(el.turnName, t.name);
    flag(el.turn, 'near', t.kind !== 'straight' && t.d < 120);
  }

  // ==== minimap ===================================================================================================
  // The whole city is drawn once at a metre per pixel; each frame turns and blits the part around the player.
  let base = null, pen = null, turnBy = 0, span = 420;
  function bakeMap() {
    const b = World.B, small = make('canvas'), W = World.HX, H = World.HZ, im = new ImageData(W, H);
    for (let i = 0; i < W * H; i++) { const sea = World.height[i] < -0.5, o = i * 4; im.data[o] = sea ? 53 : 41; im.data[o + 1] = sea ? 80 : 46; im.data[o + 2] = sea ? 91 : 50; im.data[o + 3] = 255; }
    small.width = W; small.height = H; small.getContext('2d').putImageData(im, 0, 0);
    base = make('canvas'); base.width = b.x1 - b.x0; base.height = b.z1 - b.z0;
    const c = base.getContext('2d'); c.drawImage(small, 0, 0, W * World.HS, H * World.HS); c.translate(-b.x0, -b.z0); c.lineJoin = c.lineCap = 'round';
    c.fillStyle = '#7d7f7c'; for (const l of MAP.lots) c.fillRect(l.x - l.w / 2, l.z - l.d / 2, l.w, l.d);
    c.fillStyle = '#292e32'; for (const s of MAP.solids) c.fillRect(s.x - s.w / 2, s.z - s.d / 2, s.w, s.d);
    for (const pass of [0, 1]) for (const e of World.edges) {     // dark casing under every road first, so crossings join
      c.strokeStyle = pass ? (e.cls === 'highway' ? '#F4EFE6' : e.cls === 'alley' ? '#85847e' : '#bdb9ae') : '#14171A'; c.lineWidth = e.half * 2 + (pass ? 0 : 9);
      c.beginPath(); for (let i = 0; i < e.n; i++) if (e.gap && World.inGap(e.x[i], e.z[i])) { c.stroke(); c.beginPath(); } else c.lineTo(e.x[i], e.z[i]); c.stroke();
    }
  }
  function sizeMap() { const r = Math.round(el.map.clientWidth * Math.min(2, devicePixelRatio || 1)); if (r && r !== el.map.width) el.map.width = el.map.height = r; }      // zero while the HUD is hidden

  const dart = (rot, s, fill) => { const c = pen; c.rotate(rot); c.beginPath(); c.moveTo(0, -s); c.lineTo(s * 0.72, s * 0.8); c.lineTo(0, s * 0.4); c.lineTo(-s * 0.72, s * 0.8); c.closePath(); c.lineWidth = 4; c.lineJoin = 'miter'; c.strokeStyle = '#14171A'; c.stroke(); c.fillStyle = fill; c.fill(); };
  // Marker signs: a ringed disc for a circuit (grey while shut), a house for a garage, a triangle for a timed event.
  const HOUSE = [[0, -9], [9, -2], [9, 8], [-9, 8], [-9, -2]], TRIANGLE = [[0, -10], [10, 8], [-10, 8]];
  function sign(o, big) {
    const c = pen, home = o.kind === 'garage', solid = (k, fill) => { c.fillStyle = fill; c.beginPath(); for (const [x, y] of home ? HOUSE : TRIANGLE) c.lineTo(x * k, y * k); c.closePath(); c.fill(); }; if (big) c.scale(1.35, 1.35);
    if (o.kind === 'circuit') { c.fillStyle = '#14171A'; c.beginPath(); c.arc(0, 0, 8.5, 0, TAU); c.fill(); c.lineWidth = 3; c.strokeStyle = shut(o) ? '#8b9093' : '#FFC400'; c.beginPath(); c.arc(0, 0, 5.2, 0, TAU); c.stroke(); return; }
    solid(1.1, '#14171A'); solid(0.72, home ? '#F4EFE6' : '#D8321F'); if (home) { c.fillStyle = '#14171A'; c.fillRect(-3, 0, 6, 6); }
  }

  // In a circuit race the map is the whole loop, north up, fitted to the square, with everybody on it.
  function drawLoop(ev) {
    const l = ev.circuit && loopOf(ev.circuit), c = pen, S = el.map.width, p = G.player; if (!l) return false;
    if (!l.path) l.path = new Path2D(l.d);
    const u = S / 224, k = S * 0.8 / Math.max(l.w, l.h), ox = S / 2 - (l.x0 + l.w / 2) * k, oy = S / 2 - (l.z0 + l.h / 2) * k;
    c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = '#292e32'; c.fillRect(0, 0, S, S); c.setTransform(k, 0, 0, k, ox, oy); c.lineJoin = 'round';
    c.strokeStyle = '#14171A'; c.lineWidth = 17 * u / k; c.stroke(l.path); c.strokeStyle = '#bdb9ae'; c.lineWidth = 9 * u / k; c.stroke(l.path);
    const at = (x, z) => c.setTransform(u, 0, 0, u, ox + x * k, oy + z * k);
    at(...l.start); c.rotate(l.out); c.fillStyle = '#14171A'; c.fillRect(-3.5, -11, 7, 22); c.fillStyle = '#F4EFE6'; c.fillRect(-1.5, -9, 3, 18);
    for (const o of G.cars) if (o !== p && o.pos) { at(o.pos.x, o.pos.z); c.beginPath(); c.arc(0, 0, o.star ? 6.5 : 5, 0, TAU); c.fillStyle = o.wrecked ? '#7d7f7c' : o.star ? '#FFC400' : '#D8321F'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = '#14171A'; c.stroke(); }
    at(p.pos.x, p.pos.z); dart(Math.PI - p.yaw, 12, '#F4EFE6'); return true;
  }

  function drawMap(dt) {
    const p = G.player, c = pen, S = el.map.width; if (!p || !base) return;
    if (G.event && G.event.type === 'circuit' && drawLoop(G.event)) return;
    turnBy += angleTo(turnBy, p.yaw) * ease(9, dt);
    span += (lerp(400, 620, clamp(Math.abs(p.speed || 0) / 80, 0, 1)) - span) * ease(1.5, dt);
    const k = S / span, a = turnBy + Math.PI, cos = Math.cos(a), sin = Math.sin(a), cx = S / 2, cy = S * 0.64, px = p.pos.x, pz = p.pos.z, r = Math.ceil(span * 0.86), u = S / 224;
    c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = '#35505B'; c.fillRect(0, 0, S, S);
    c.setTransform(cos * k, sin * k, -sin * k, cos * k, cx, cy);
    c.drawImage(base, px - World.B.x0 - r, pz - World.B.z0 - r, r * 2, r * 2, -r, -r, r * 2, r * 2);
    if (way && way.line) { c.translate(-px, -pz); c.strokeStyle = '#FFC400'; c.lineWidth = 6 * u / k; c.lineJoin = 'round'; c.stroke(way.line); }
    c.setTransform(1, 0, 0, 1, 0, 0);
    // A mark at a world position; `keep` holds it on the rim when it is off the map.
    const mark = (x, z, keep, draw) => {
      const dx = (x - px) * k, dz = (z - pz) * k; let mx = cx + dx * cos - dz * sin, my = cy + dx * sin + dz * cos; const m = 9 * u, off = mx < m || my < m || mx > S - m || my > S - m;
      if (off) { if (!keep) return; const f = Math.min(mx < cx ? (cx - m) / (cx - mx) : (S - m - cx) / Math.max(1e-6, mx - cx), my < cy ? (cy - m) / (cy - my) : (S - m - cy) / Math.max(1e-6, my - cy)); mx = cx + (mx - cx) * f; my = cy + (my - cy) * f; }
      c.setTransform(u, 0, 0, u, mx, my); draw(off);
    };
    const near = (list, found, color) => { for (const o of list) if (Math.abs(o.x - px) < 110 && Math.abs(o.z - pz) < 110 && !(found && found.has(o.id))) mark(o.x, o.z, false, () => { c.fillStyle = '#14171A'; c.fillRect(-5, -5, 10, 10); c.fillStyle = color; c.fillRect(-3, -3, 6, 6); }); };
    const f = G.found || {}; near(World.snitches, f.snitch, '#F4EFE6'); near(World.boards, f.board, '#D8321F');
    const ev = G.event, stops = (ev && ev.stops) || [];
    for (let i = stops.length - 1; i >= (ev && ev.stop || 0); i--) mark(stops[i].x, stops[i].z, i === ev.stop, () => { const s = i === ev.stop ? 8 : 5.5; c.rotate(Math.PI / 4); c.fillStyle = '#14171A'; c.fillRect(-s - 2, -s - 2, s * 2 + 4, s * 2 + 4); c.fillStyle = i === ev.stop ? '#FFC400' : '#F4EFE6'; c.fillRect(-s, -s, s * 2, s * 2); });
    if (!ev) {      // the marker chosen, or else the closest open circuit, waits on the rim
      let lead = goalSpot(), bd = 1e9; if (!lead) for (const o of marks()) { const d = Math.hypot(o.x - px, o.z - pz); if (o.kind === 'circuit' && d < bd && !shut(o)) { bd = d; lead = o; } }
      for (const o of marks()) if (o !== lead) mark(o.x, o.z, false, () => sign(o)); if (lead) mark(lead.x, lead.z, true, () => sign(lead, true));
    }
    for (const o of G.cars) if (o !== p && o.pos && !o.wrecked) mark(o.pos.x, o.pos.z, true, off => dart(turnBy - o.yaw, off ? 6 : 9, '#D8321F'));
    mark(px, pz, false, () => dart(turnBy - p.yaw, 12, '#F4EFE6'));
  }

  // ==== nerve =====================================================================================================
  let segs = [], tapeMax = 0;
  const share = i => (i ? 50 : 100);
  function buildTape(max) {
    const lost = tapeMax && max < tapeMax, was = segs.length, n = 1 + Math.max(0, Math.round((max - 100) / 50));
    if (lost && !calm.matches) for (let i = n; i < was; i++) {      // the lost piece snaps off and drops
      const s = segs[i].box, g = make('div', 'seg lost'); g.style.left = s.offsetLeft + 'px'; g.style.width = s.offsetWidth + 'px'; el.tape.append(g);
      g.animate([{ transform: 'none', opacity: 1 }, { transform: 'translate(.6rem, -.9rem) rotate(4deg)', opacity: 1, offset: 0.25 }, { transform: 'translate(2.2rem, 7rem) rotate(38deg)', opacity: 1 }], { duration: 620, easing: 'cubic-bezier(.4,0,.8,.6)' }).onfinish = () => g.remove();
      el.nerve.animate([{ translate: '0' }, { translate: '-.7rem .3rem' }, { translate: '.5rem -.2rem' }, { translate: '-.2rem 0' }, { translate: '0' }], 260);
    }
    for (const s of segs.splice(n)) s.box.remove();
    while (segs.length < n) { const box = make('div', tapeMax ? 'seg new' : 'seg'), fill = make('i'); box.style.flex = share(segs.length); box.append(fill); el.tape.append(box); segs.push({ box, fill }); }
    tapeMax = max;
    el.tape.style.width = 46 + 54 * clamp((max - 100) / 150, 0, 1) + '%';      // the tape itself gets longer, so a bigger tank reads at a glance
  }
  function drawNerve(p) {
    const max = p.nerveMax || 100, n = p.nerve || 0; if (max !== tapeMax) buildTape(max);
    let at = 0; segs.forEach((s, i) => { slide(s.fill, (n - at) / share(i)); at += share(i); });
    const full = n >= max - 0.5 && !p.surging; flag(el.nerve, 'full', full); flag(el.nerve, 'burn', p.surging);
    text(el.nerveText, p.surging ? 'Surge' : full ? 'Nerve full' : 'Nerve');
  }

  // ==== short messages ============================================================================================
  let feed = [], calls = [], call = null, countT = 0, wreckBy = '';
  // One row of at most three plates. A repeat refreshes its own plate instead of adding another.
  function risk(key, label, held, good) {
    let r = feed.find(f => f.key === key);
    if (!r) {
      if (feed.length > 2) feed.shift().box.remove();
      r = { key, held, n: 0, sec: 0.5, since: 0, box: make('span', good ? 'risk good' : 'risk', label), num: make('b') }; r.box.append(r.num); show(r.num, false); feed.push(r); el.feed.append(r.box);
    }
    r.n++; r.since = 0; r.ttl = held ? 0.9 : 1.5;
  }
  function drawFeed(dt) {
    for (let i = feed.length - 1; i >= 0; i--) {
      const r = feed[i]; r.ttl -= dt; r.since += dt; if (r.since < 0.55) r.sec += dt;      // lasting risks report every half second
      if (r.ttl <= 0) { r.box.remove(); feed.splice(i, 1); continue; }
      const t = r.held ? (r.sec >= 1 ? Math.floor(r.sec) + ' s' : '') : r.n > 1 ? 'x' + r.n : ''; text(r.num, t); show(r.num, !!t);
    }
  }
  const announce = (name, how, calmLook, t = 1.6) => { calls.push({ name, how, calmLook, t }); if (calls.length > 3) calls.shift(); };
  function drawCall(dt) {
    if (call) { call.t -= dt; if (call.t <= 0 || (calls.length && call.t < 0.8)) call = null; }
    if (!call && calls.length) { call = calls.shift(); el.call.hidden = true; void el.call.offsetWidth; flag(el.call, 'calm', call.calmLook); text(el.callName, call.name); text(el.callHow, call.how); show(el.callHow, !!call.how); }
    show(el.call, !!call);
  }
  // In a pile-up the wreck is the point: no way back in, but a blast once it is charged (three at most, see rules.js).
  function drawPrompt() {
    const p = G.player, e = G.event, w = p.wrecked, pile = e && e.type === 'pileup', blast = pile && w && e.armed >= 1 && (e.blasts || 0) < 3, on = pile ? blast : w ? p.wreckT > 0.5 : stray;
    show(el.prompt, on); if (!on) return;
    flag(el.prompt, 'go', blast);
    text(el.promptBig, blast ? 'Blast ready' : w ? 'Wrecked' + (wreckBy ? ' by ' + wreckBy : '') : 'Going the wrong way');
    text(el.promptSmall, blast ? (G.onPad ? 'A' : 'E') + ': set it off' : w ? (G.onPad ? 'A' : 'Space') + ': get back in' : stopNow() ? stopNow().name + ' is the other way' : 'Turn round');
  }
  // The next landmark of a race, or in free driving the marker you set out for.
  const stopNow = () => { const e = G.event; return e ? e.stops && e.stops[e.stop || 0] : goalSpot(); };

  // ==== event readouts ============================================================================================
  // ==== money and points ==========================================================================================
  const WHY = { prize: 'prize money', scrap: 'scrap', taken: 'scrapped', forfeit: 'race abandoned', car: 'car', part: 'parts', style: 'styling', sale: 'car sold' };
  let lines = [], clipT = 0;
  function cashLine({ amount, why }) {
    if (!driving || !amount) return; if (lines.length > 2) lines.shift().box.remove();
    const box = make('p', amount < 0 ? 'loss' : '', gain(amount) + ' ' + (WHY[why] || why || '')); lines.push({ box, t: 2.6 }); el.cashLines.append(box);
  }
  function wallet(cash, points) { const c = G.career; text(cash, money(c.cash)); flag(cash, 'owing', c.cash < 0); text(points, many(c.points, 'point')); }
  function drawMoney(dt) {
    for (let i = lines.length - 1; i >= 0; i--) if ((lines[i].t -= dt) <= 0) { lines[i].box.remove(); lines.splice(i, 1); }
    show(el.purse, !G.event); if (!G.event) wallet(el.cash, el.points); clipT -= dt; show(el.clip, clipT > 0);
  }

  let boardFor, orderT = 0;
  function buildBoard(ev) {
    boardFor = ev; orderT = 0; const type = ev && ev.type; show(el.board, !!ev); show(el.order, type === 'circuit'); show(el.downs, false); if (!ev) return;
    show(el['b-race'], placed(ev)); show(el['b-score'], !placed(ev)); show(el.stopsLeft, type === 'race'); show(el.extras, type === 'pileup'); show(el.blast, type === 'pileup');
    text(el.scoreUnit, type === 'tally' ? 'scrapped' : 'damage'); el.targets.replaceChildren(...targetRow(ev.need || (ev.def && ev.def.medal), type));
    el.stopsLeft.replaceChildren(...(ev.stops || []).map(() => make('i')));
  }
  // Medal numbers, hardest last, as they are reached.
  const targetRow = (need, type) => MEDALS.map((m, i) => [m, need && need[i]]).filter(q => q[1] !== undefined && q[1] !== null).reverse().map(([m, n]) => { const li = make('li'); li.append(make('span', 'dia ' + m), target(type, n)); li._need = n; li.title = m; return li; });
  function drawBoard(ev) {
    if (ev !== boardFor) buildBoard(ev);
    const timed = ev && !placed(ev); show(el.clock, timed); if (!ev) return;
    if (timed) {
      const got = ev.type === 'tally' ? ev.count || 0 : ev.score || 0;
      text(el.clock, time(ev.left)); flag(el.clock, 'low', ev.left < 10.5); text(el.score, ev.type === 'pileup' ? money(got) : number(got));
      for (const li of el.targets.children) { const on = got >= li._need; flag(li, 'got', on); flag(li.firstChild, 'off', !on); }
      if (ev.type === 'pileup') {
        const armed = ev.armed || 0; text(el.mult, 'x' + (Math.round((ev.mult || 1) * 10) / 10)); text(el.hits, (ev.hits || 0) + (ev.hits === 1 ? ' car involved' : ' cars involved'));
        slide(el.blastFill, armed); flag(el.blast, 'ready', armed >= 1); text(el.blastText, armed >= 1 ? 'Blast ready' : 'Blast');
      }
      return;
    }
    const pl = ev.place || 1 + G.cars.filter(c => c.dist < G.player.dist).length, of = ev.type === 'circuit' ? G.cars.length : ev.racers, stop = stopNow();
    if (el.place._n !== pl) { if (el.place._n) replay(el.place, 'pop'); el.place._n = pl; }
    text(el.placeN, pl); text(el.placeO, suffix(pl)); text(el.placeOf, of ? 'of ' + of : ''); flag(el.place, 'lead', pl === 1);
    if (ev.type === 'circuit') return drawLaps(ev);
    text(el.stopName, stop ? stop.name : 'Finish'); text(el.finish, ev.dist === undefined ? '' : metres(ev.dist) + ' to finish');
    for (let i = 0; i < el.stopsLeft.children.length; i++) { const s = el.stopsLeft.children[i]; flag(s, 'done', i < (ev.stop || 0)); flag(s, 'next', i === (ev.stop || 0)); }
  }

  // Laps, times, the five places around yours with the gaps to your neighbours, and what the scraps have come to.
  function drawLaps(ev) {
    text(el.stopName, `Lap ${ev.lap || 1} of ${ev.laps || '?'}`); text(el.finish, lap(Math.max(0, ev.lapT || 0))); show(el.bestLap, !!ev.best); if (ev.best) text(el.bestLap, 'Best ' + lap(ev.best));
    const net = (ev.earned || 0) - (ev.lost || 0); show(el.downs, !!(ev.count || ev.lost)); text(el.downsN, many(ev.count || 0, 'scrap')); text(el.downsNet, gain(net)); flag(el.downs, 'loss', net < 0);
    if (--orderT > 0) return; orderT = 12;
    const list = Rules.order(), me = list.indexOf(G.player), from = clamp(me - 2, 0, Math.max(0, list.length - 5));
    while (el.order.children.length < Math.min(5, list.length)) { const li = make('li'); li.append(make('b'), make('span'), make('em', '', 'Rival'), make('i')); el.order.append(li); }
    [...el.order.children].forEach((li, i) => {
      const at = from + i, c = list[at], g = at === me - 1 ? ev.ahead : at === me + 1 ? ev.behind : null; if (!c) return;
      text(li.children[0], at + 1); text(li.children[1], c === G.player ? 'You' : c.name); show(li.children[2], !!c.star); text(li.children[3], g && Number.isFinite(g.gap) ? (at < me ? '\u2212' : '+') + g.gap.toFixed(1) : ''); flag(li, 'you', c === G.player);
    });
  }

  let street = '', streetT = 0;
  function findStreet() {
    const p = G.player.pos, lot = MAP.lots.find(l => Math.abs(p.x - l.x) < l.w / 2 && Math.abs(p.z - l.z) < l.d / 2), n = lot ? null : World.nearest(p.x, p.z), name = lot ? lot.name : n && n.dist < 3 ? n.e.name : '';
    if (name && name !== street) { street = name; streetT = 3; text(el.street, name); }
  }

  let frames = 0, spent = 0;
  function drawFps(dt) {
    show(el.fps, G.settings.showFps && el.fps._text); if (!G.settings.showFps) return;
    frames++; spent += dt; if (spent >= 0.5) { text(el.fps, Math.round(frames / spent) + ' fps'); frames = spent = 0; }
  }

  function update(dt) {
    if (Replay.on) return drawReplay();
    if (!driving || !G.player) return;
    const p = G.player, racing = G.event && G.event.type === 'race';
    sinceSlow += dt; sinceStreet += dt;
    if (sinceSlow > 0.5) { sinceSlow = 0; if (racing) findWay(); else if (G.event && G.event.type === 'circuit') checkCircuit(G.event); else if (!G.event && goalSpot()) { findWay(); stray = false; } else { way = null; stray = false; } }
    if (sinceStreet > 0.25) { sinceStreet = 0; findStreet(); }
    text(el.speed, Math.round(Math.abs(p.speed || 0) * 3.6)); text(el.gear, (p.speed || 0) < -0.5 ? 'R' : p.gear || 1); flag(el.dash, 'surge', p.surging);
    const rev = Math.round((1 - clamp(p.rpm || 0, 0, 1)) * 100); if (el.rev._v !== rev) { el.rev._v = rev; el.rev.style.clipPath = `inset(0 ${rev}% 0 0)`; }
    drawNerve(p); drawBoard(G.event); drawTurn(dt); drawFeed(dt); drawCall(dt); drawPrompt(); drawMap(dt); drawMoney(dt); drawFps(dt);
    streetT -= dt; flag(el.street, 'on', streetT > 0);
    if (countT > 0) { countT -= dt; if (countT <= 0) show(el.count, false); }
  }

  function clearDrive() {
    for (const f of [...feed, ...lines]) f.box.remove(); lines = []; clipT = 0; setOffer(null); against = 0; feed = []; calls = []; call = null; way = null; stray = false; low = lastShort = 1e9; countT = 0; street = ''; streetT = 0; wreckBy = ''; boardFor = undefined; sinceSlow = sinceStreet = 1; el.place._n = 0;
    show(el.count, false); pip(false);
  }
  function pip(on, label = '') { el.pip.classList.toggle('on', !!on); el.pipLabel.textContent = label; el.pipLabel.hidden = !label; }

  // ==== menus =====================================================================================================
  const FOCUS = 'button:not([disabled]), input', last = {};
  const items = () => [...$('s-' + screen).querySelectorAll(FOCUS)].filter(b => b.offsetParent);
  const pressed = (box, on) => { for (const b of box.children) b.setAttribute('aria-pressed', String(on(b))); };

  // The highlight is a class, because :focus does not show in a window that is not active, and a controller works there.
  let lit = null;
  const light = b => { if (lit) lit.classList.remove('lit'); lit = b; if (b) b.classList.add('lit'); };
  const focus = (b, opts) => { b.focus(opts); light(b); };

  function open(name) {
    if (screen) last[screen] = document.activeElement;
    if (name === 'main' || name === 'pause') parent = name;
    if (screen === 'garage' && name !== 'garage') leaveShop(); else if (name === 'garage' && screen !== 'garage') enterShop();
    openedAt = performance.now();
    screen = name; show(el.menu, !!name);
    if (!name) { if (document.activeElement) document.activeElement.blur(); return; }
    for (const s of el.menu.children) s.hidden = s.id !== 's-' + name;
    el.menu.className = /results|controls|events/.test(name) ? 'wide' : name;
    ({ main: fillMain, events: fillEvents, garage: drawShop, replays: fillClips, settings: fillSettings, pause: fillPause, results: fillResults }[name] || (() => {}))();
    const list = items(), back = last[name], first = name === 'garage' ? list.find(b => b.dataset.car && b.getAttribute('aria-pressed') === 'true') : list[0];
    focus(list.includes(back) && !/pause|results|garage/.test(name) ? back : first || list[0], { preventScroll: name === 'results' });
  }

  function fillMain() {
    show(el.nosave, !Game.keeps());
    const f = G.found || {}, rows = [['Snitches smashed', f.snitch, World.snitches], ['Signboards', f.board, World.boards], ['Barricades', f.gate, World.gates]];
    const mine = make('div'), b = make('b'), pts = make('span'), dd = make('dd'); wallet(b, pts); dd.append(b, ', ', pts); mine.append(make('dt', '', 'Your purse'), dd);
    el.found.replaceChildren(mine, ...rows.map(([name, got, all]) => { const d = make('div'); d.append(make('dt', '', name), make('dd', '', `${got ? got.size : 0} of ${all.length}`)); return d; }));
  }
  // A stored best is a time in seconds for races, a count or a sum of damage for the rest.
  const best = (def, v) => (typeof v !== 'number' ? String(v) : def.type === 'race' ? lap(v) : def.type === 'pileup' ? money(v) : number(v));
  // Circuits, timed events and the ladder of rivals. Moving over a row shows its sheet; choosing it makes it the destination.
  const LISTS = [['circuit', 'Circuits'], ['event', 'Timed events'], ['ladder', 'Rivals']];
  let eventTab = 'circuit';
  function fillEvents() {
    const steps = eventTab === 'ladder', now = document.activeElement, key = now && now.dataset.key;
    el.eventTabs.replaceChildren(...LISTS.map(([id, name]) => button('list:' + id, name, { list: id }, id === eventTab))); show(el.eventPage, !steps); show(el.ladder, steps);
    text(el.eventNote, steps ? 'One of them turns up at every circuit race. Finish ahead of them often enough and the dealer starts selling a car they were keeping from you.' : 'Choose one to set it as your destination. Drive there and stop at the marker to take part.');
    if (steps) el.ladder.replaceChildren(ladder());
    else {
      const list = eventTab === 'circuit' ? CIRCUITS.slice().sort((a, b) => a.tier - b.tier) : EVENTS, rows = list.map(d => marks().find(o => o.kind === eventTab && o.ref === d.id)).filter(Boolean).map(o => {
        const d = about(o), b = button('spot:' + o.id, '', { spot: o.id }), rec = (G.records || {})[d.id], place = G.career.results[d.id], no = shut(o), got = make('span', 'best'), medal = o.kind === 'circuit' ? MEDALS[place - 1] : rec && rec.medal; b.className = no ? 'event shut' : 'event';
        got.append(G.guide === o.id ? 'Destination' : no ? many(ECONOMY.tiers[d.tier - 1], 'point') : place && o.kind === 'circuit' ? ordinal(place) : rec ? best(d, rec.best) : 'New'); if (medal) got.append(make('span', 'dia ' + medal));
        b.append(make('strong', '', d.name), make('em', '', o.kind === 'circuit' ? 'Tier ' + d.tier : d.kind), got); return b;
      });
      el.events.replaceChildren(...rows); if (rows.length) showSheet(rows.find(b => b.dataset.key === key) || rows[0]);
    }
    refocus('events', key);
  }
  // Pages that are drawn again from scratch keep the focus on the control with the same key.
  const refocus = (page, key) => { const b = key && el['s-' + page].querySelector(`[data-key="${CSS.escape(key)}"]`); if (b) focus(b, { preventScroll: true }); return !!b; };
  function showSheet(b) {
    const o = marks().find(q => q.id === b.dataset.spot); if (!o) return; for (const q of el.events.children) q.classList.toggle('on', q === b);
    sheet(el.eventSheet, o); if (shut(o)) el.eventSheet.append(make('p', 'shutNote', needs(about(o))));
  }
  function setOut(id) { Game.guide(id); if (parent === 'pause') Game.resume(); else Game.free(); }
  function ladder() {
    const now = Career.rung(), at = now ? LADDER.indexOf(now) : LADDER.length, ol = make('ol', 'ladder');
    LADDER.forEach((l, i) => {
      const li = make('li', i === at ? 'now' : i < at ? 'done' : ''), won = G.career.wins[l.id] | 0, name = (RIVALS.find(q => q.id === l.id) || { name: l.id }).name, car = CARS[l.opens].name, pips = make('i', 'pips'); for (let n = 0; n < l.wins; n++) pips.append(make('i', n < won ? 'done' : ''));
      li.append(make('b', '', i + 1), make('strong', '', name), pips, make('span', '', i < at ? `Beaten. The ${car} is at the dealer.` : `Beat them ${times(l.wins - won)}${won ? ' more' : ''} to open the ${car}.`)); ol.append(li);
    }); return ol;
  }

  // ==== replays ===================================================================================================
  let doomed = null, replayFrom = null, opener = null;
  function fillClips() {
    const now = document.activeElement, key = now && now.dataset.key, all = Replay.list().slice().reverse(), day = t => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    el.clips.replaceChildren(...all.map(c => {
      const row = make('div', 'clip'), at = CIRCUITS.find(k => k.id === c.circuit), del = (id, label, value) => { const b = button(id + c.i, label, { [id]: value }); b.className = 'item small'; return b; };
      if (doomed === c.i) { row.append(make('p', '', `Delete "${c.title}"? It cannot be brought back.`), del('spare', 'Keep it', ''), del('erase', 'Delete it', c.i)); return row; }
      const b = button('clip:' + c.when, '', { clip: c.i }); b.className = 'event'; b.append(make('strong', '', c.title), make('span', 'best', c.seconds + ' s'), make('span', 'blurb', `${at ? at.name : 'In the city'}, ${day(c.when)}`));
      row.append(b, del('doom', 'Delete', c.i)); return row;
    }));
    text(el.clipNote, all.length ? 'Six replays are kept. Saving a seventh drops the oldest.' : 'Nothing saved yet. After a crash, pause and choose Watch last crash, then save it. Six replays are kept, and a seventh drops the oldest.');
    refocus('replays', key);
  }
  function clipClick(d) {
    if (d.clip) { if (!Game.replay('play', +d.clip)) sound('back'); return true; }
    if (d.doom) doomed = +d.doom; else if (d.spare !== undefined) doomed = null; else if (d.erase) { Replay.remove(+d.erase); doomed = null; } else return false;
    fillClips(); focus(el.clips.querySelector('[data-spare]') || items()[0]); return true;
  }
  // The bar at the foot of the picture. The page the replay was opened from comes back when it closes.
  function onReplay(d) {
    if (d.on && !d.end) { replayFrom = screen; opener = document.activeElement; screen = null; show(el.menu, false); show(el.hud, false); show(el.replay, true); if (opener) opener.blur(); text(el.replayTitle, Replay.clip ? Replay.clip.title : 'Replay'); text(el.replaySave, Replay.saved() ? 'Saved' : 'Save'); }
    if (d.on) return; show(el.replay, false); const key = opener && opener.dataset.key; open(replayFrom || (G.paused ? 'pause' : 'main'));
    if (opener && opener.isConnected && opener.offsetParent) focus(opener); else if (screen) refocus(screen, key);
  }
  function drawReplay() {
    slide(el.replayFill, Replay.t / (Replay.len || 1)); text(el.replayTime, `${Replay.t.toFixed(1)} of ${Replay.len.toFixed(1)} s`); text(el.replayPause, Replay.t >= Replay.len - 0.01 ? 'Play again' : Replay.paused ? 'Play' : 'Pause');
    if (el.replay._pad !== !!G.onPad) { el.replay._pad = !!G.onPad; for (const k of el.replay.querySelectorAll('kbd')) { k._key = k._key || k.textContent; const v = G.onPad ? k.dataset.pad : k._key; text(k, v); show(k, !!v); } }
  }

  // ==== garage ====================================================================================================
  // shop: { tab, car (shown), part, slot, trial (a look being tried on), selling, said, mix (the colour sliders) }
  const PAGES = [['cars', 'Cars'], ['parts', 'Upgrades'], ['style', 'Style']], SLOTS = [['paint', 'Paint'], ['finish', 'Finish'], ['second', 'Second colour'], ['livery', 'Livery'], ['rims', 'Rims'], ['rimPaint', 'Rim paint'], ['wing', 'Wing'], ['kit', 'Body kit'], ['hood', 'Bonnet'], ['tint', 'Windows']];
  const PALETTE = [['#f4efe6', 'Chalk'], ['#c9c4b9', 'Limestone'], ['#8c9296', 'Zinc'], ['#4a4f53', 'Slate'], ['#17191b', 'Tar'], ['#6e1a20', 'Oxblood'], ['#c62f1f', 'Signal red'], ['#d86a1e', 'Amber'], ['#e9b824', 'Mustard'], ['#76803a', 'Moss'], ['#1f5a3c', 'Bottle green'], ['#2f7f7a', 'Copper green'], ['#8fb8bb', 'Duck egg'], ['#2b62a0', 'Harbour blue'], ['#1f2d4a', 'Navy'], ['#5b3a55', 'Damson'], ['#8a5a36', 'Bronze'], ['#d6b59c', 'Sand']];
  const isColour = slot => slot in LOOKS.colour, choices = slot => (slot === 'finish' ? Object.keys(LOOKS.finish).map(k => [k, LOOKS.finish[k].name]) : LOOKS[slot].map((o, i) => [i, o.name]));
  let shop = { tab: 'cars' }, previewed = '';
  const owned = id => G.career.owned[id], ownedLook = () => owned(shop.car).look, slotName = k => SLOTS.find(s => s[0] === k)[1];
  const tried = () => SLOTS.map(s => s[0]).filter(k => shop.trial[k] !== ownedLook()[k]);

  function enterShop() { shop = { tab: 'cars', car: G.career.car, part: 'engine', slot: 'paint', said: '' }; previewed = ''; }
  function leaveShop() { previewed = ''; Game.preview(null); }
  function preview() {
    const look = shop.tab === 'style' ? shop.trial : owned(shop.car) ? ownedLook() : Career.stock(shop.car), key = shop.car + JSON.stringify(look);
    if (key !== previewed) { previewed = key; Game.preview(shop.car, { ...look }); }
  }
  // Why something cannot be bought, or nothing if it can.
  const lack = price => { const c = G.career.cash; return c >= price ? '' : c < 0 ? `You owe ${money(-c)}. Race it off before you buy anything.` : `You are ${money(price - c)} short.`; };

  const BARS = [['Speed', 'top'], ['Pull', 'accel'], ['Brakes', 'brake'], ['Grip', 'grip'], ['Toughness', 'tough'], ['Shove', 'shunt'], ['Nerve', 'earn']];
  let range = null;
  // One bar per quality, from the weakest standard car to the best fully tuned one. `b` is the car with the next part fitted.
  function statBars(a, b) {
    if (!range) { const ids = Object.keys(CARS), full = {}; for (const p in UPGRADES) full[p] = 3; range = {}; for (const [, k] of BARS) range[k] = [Math.min(...ids.map(id => CARS[id][k])), Math.max(...ids.map(id => Career.spec(id, full)[k]))]; }
    const dl = make('dl', 'stats');
    for (const [name, k] of BARS) {
      const [lo, hi] = range[k], pc = v => 15 + 85 * (v - lo) / (hi - lo), say = v => Math.round(k === 'top' ? v * 3.6 : pc(v)), v = pc(a[k]), w = b ? pc(b[k]) : v, bar = make('i'), dd = make('dd'), num = make('span', '', say(a[k]));
      bar.style.setProperty('--v', v + '%'); bar.style.setProperty('--w', w + '%'); if (w > v + 0.01) num.append(' to ', make('b', '', say(b[k]))); if (k === 'top') num.append(' km/h'); dd.append(bar, num); dl.append(make('dt', '', name), dd);
    }
    return dl;
  }
  const button = (key, label, data, on) => { const b = make('button', '', label); b.type = 'button'; b.dataset.key = key; Object.assign(b.dataset, data); if (on !== undefined) b.setAttribute('aria-pressed', String(on)); return b; };
  const group = (cls, label, kids) => { const d = make('div', cls); d.setAttribute('role', 'group'); d.setAttribute('aria-label', label); d.append(...kids); return d; };

  const DRAW = {
    cars() {
      const id = shop.car, c = CARS[id], tag = k => (k === G.career.car ? 'Driving' : owned(k) ? 'Owned' : Career.locked(k) ? 'Locked' : money(Career.price(k)));
      const list = group('stock', 'Cars', Object.keys(CARS).sort((a, b) => Career.price(a) - Career.price(b)).map(k => { const b = button('car:' + k, CARS[k].name, { car: k }, k === id); b.append(make('span', owned(k) ? 'mine' : '', tag(k))); return b; }));
      return [list, make('h3', 'carName', c.name), make('p', 'carBlurb', c.blurb), statBars(owned(id) ? Career.spec(id) : c)];
    },
    parts() {
      const id = shop.car, up = owned(id).up, n = up[shop.part] | 0;
      const list = group('stock one', 'Parts', Object.keys(UPGRADES).map(k => {
        const b = button('part:' + k, UPGRADES[k].name, { part: k }, k === shop.part), pips = make('i', 'pips'), price = Career.upgradePrice(id, k), cost = price === null ? 'Complete' : money(price); for (let i = 0; i < 3; i++) pips.append(make('i', i < (up[k] | 0) ? 'done' : ''));
        b.append(pips, make('span', '', cost)); b.setAttribute('aria-label', `${UPGRADES[k].name}, stage ${up[k] | 0} of 3, ${price === null ? 'complete' : 'next stage ' + cost}`); return b;
      }));
      return [make('h3', 'carName', CARS[id].name), list, statBars(Career.spec(id), n < 3 ? Career.spec(id, { ...up, [shop.part]: n + 1 }) : null)];
    },
    style() {
      const id = shop.car, slot = shop.slot, look = shop.trial, mine = ownedLook(), what = slotName(slot), side = make('div', 'options'), cols = make('div', 'cols');
      const list = group('stock one', 'What to change', SLOTS.map(([k, name]) => { const b = button('slot:' + k, name, { slot: k }, k === slot), s = isColour(k) ? make('span', 'chip') : make('span', '', choices(k).find(q => q[0] === look[k])[1]); if (isColour(k)) s.style.setProperty('--p', look[k]); b.append(s); return b; }));
      if (isColour(slot)) {
        const own = slot === 'paint' ? CARS[id].paints.map((p, i) => [p, 'Factory colour ' + (i + 1)]) : [], all = [...own, ...PALETTE.filter(q => !own.some(o => o[0] === q[0]))];
        side.append(make('p', 'facts', `Any colour, ${money(Career.lookPrice(id, slot, look[slot]))}`), group('swatches', what, all.map(([hex, name]) => { const b = button('hex:' + hex, '', { hex }, hex === look[slot]); b.style.setProperty('--p', hex); b.setAttribute('aria-label', name); b.title = name; return b; })), mixer(look[slot]));
        if (slot === 'second' && !look.livery) side.append(make('p', 'note', 'You will only see this with a livery on.'));
      } else side.append(group('stock one', what, choices(slot).map(([v, name]) => { const b = button('pick:' + v, name, { pick: v }, v === look[slot]), price = Career.lookPrice(id, slot, v); b.append(make('span', v === mine[slot] ? 'mine' : '', v === mine[slot] ? 'Fitted' : price ? money(price) : 'Free')); return b; })));
      cols.append(list, side); return [make('h3', 'carName', CARS[id].name), cols];
    },
  };

  // Free colour: three sliders rather than the browser's own picker, which a controller cannot open.
  const toHex = ({ h, s, l }) => { const a = s * Math.min(l, 1 - l), f = n => { const k = (n + h * 12) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }; return '#' + f(0) + f(8) + f(4); };
  const fromHex = c => { const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255), hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo, l = (hi + lo) / 2; return { h: !d ? 0 : ((hi === r ? (g - b) / d + 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) % 6) / 6, s: d ? d / (1 - Math.abs(2 * l - 1)) : 0, l }; };
  function mixer(hex) {
    if (!shop.mix || toHex(shop.mix) !== hex) shop.mix = fromHex(hex);      // keep the sliders where the hand left them: grey has no hue
    const box = make('div', 'mixer');
    for (const [k, name] of [['h', 'Hue'], ['s', 'Strength'], ['l', 'Light']]) { const i = make('input'), t = make('label', '', name); i.type = 'range'; i.min = 0; i.max = 1; i.step = 0.02; i.value = shop.mix[k]; i.dataset.mix = k; i.dataset.key = i.id = t.htmlFor = 'mix-' + k; box.append(t, i); }
    tintMixer(box); return box;
  }
  function tintMixer(box) { const { l } = shop.mix, at = q => toHex({ ...shop.mix, ...q }), mid = clamp(l, 0.25, 0.75); box.style.setProperty('--s0', at({ s: 0, l: mid })); box.style.setProperty('--s1', at({ s: 1, l: mid })); box.style.setProperty('--l', at({ l: 0.5 })); }

  function drawShop() {
    const page = el['s-garage'], now = document.activeElement, key = now && now.dataset.key, top = page.scrollTop;
    if (shop.tab !== 'cars' && !owned(shop.car)) shop.car = G.career.car;
    if (shop.trialOf !== shop.car || !shop.trial) { shop.trialOf = shop.car; shop.trial = owned(shop.car) ? { ...ownedLook() } : null; }
    wallet(el.shopCash, el.shopPoints); el.shopTabs.replaceChildren(...PAGES.map(([id, name]) => button('tab:' + id, name, { tab: id }, id === shop.tab)));
    el.shop.replaceChildren(...DRAW[shop.tab]()); drawDeal(); preview(); refocus('garage', key); page.scrollTop = top;
  }

  // The foot of the page: what the press of a button would do, what it costs, and why it cannot be done.
  function drawDeal() {
    const id = shop.car, name = CARS[id].name, have = owned(id), acts = []; let note = '', price = 0, bad = false;
    const act = (key, label, fn, no) => { const b = button('deal:' + key, label, { deal: key }); b.className = 'item small'; b._fn = fn; if (no) { b.setAttribute('aria-disabled', 'true'); bad = true; } acts.push(b); };
    if (shop.selling) {
      note = `Sell the ${name} for ${money(Career.worth(id))}? Everything fitted to it goes too.`; act('keep', 'Keep it', () => { shop.selling = false; });
      act('sell', 'Sell it', () => { const got = Career.worth(id); if (Career.sell(id)) { shop.selling = false; shop.car = G.career.car; Game.saved(); shop.said = `Sold the ${name} for ${money(got)}. You are driving the ${CARS[shop.car].name}.`; } });
    } else if (shop.tab === 'cars' && !have) {
      const lock = Career.locked(id); price = Career.price(id); note = lock ? `Beat ${lock.rival} ${times(lock.need - lock.wins)}${lock.wins ? ' more' : ''} and the dealer will sell you one.` : lack(price);
      act('buy', 'Buy for ' + money(price), () => { if (Career.buy(id)) { Game.saved(); shop.said = `The ${name} is yours. You are driving it now.`; } }, note);
    } else if (shop.tab === 'cars') {
      if (id !== G.career.car) act('use', 'Drive this car', () => { G.career.car = id; Game.saved(); shop.said = `You are driving the ${name}.`; });
      if (Object.keys(G.career.owned).length < 2) note = 'This is your only car, so you cannot sell it.'; else act('ask', 'Sell for ' + money(Career.worth(id)), () => { shop.selling = true; });
    } else if (shop.tab === 'parts') {
      const part = shop.part, what = UPGRADES[part].name; price = Career.upgradePrice(id, part);
      if (price === null) note = `${what}: all three stages fitted.`; else { const n = (have.up[part] | 0) + 1; note = lack(price); act('fit', `Fit stage ${n} for ${money(price)}`, () => { if (Career.upgrade(id, part)) { Game.saved(); shop.said = `${what}: stage ${n} fitted.`; } }, note); }
    } else {
      const list = tried(); for (const k of list) price += Career.lookPrice(id, k, shop.trial[k]);
      if (!list.length) note = 'Try anything on for free. You pay when you buy.';
      else {
        note = lack(price); act('wear', price ? 'Buy for ' + money(price) : 'Fit for free', () => { const n = list.filter(k => Career.style(id, k, shop.trial[k])).length; if (n) { Game.saved(); shop.said = many(n, 'change') + ' made.'; } }, note);
        note = note || `Trying on: ${list.map(k => slotName(k).toLowerCase()).join(', ')}.`; act('strip', 'Undo', () => { shop.trial = { ...ownedLook() }; });
      }
    }
    if (!shop.selling) act('back', parent ? 'Back' : 'Drive out');
    text(el.dealNote, shop.said || note); flag(el.dealNote, 'bad', !shop.said && bad); el.dealButtons.replaceChildren(...acts);
  }
  // Show what a row stands for: when the focus reaches it, and when it is pressed. False if it is showing already.
  function peek(b) {
    const d = b.dataset; if (d.list && d.list !== eventTab) { eventTab = d.list; fillEvents(); return true; }
    const k = ['tab', 'car', 'part', 'slot'].find(q => d[q] !== undefined); if (!k || shop[k] === d[k]) return false;
    shop[k] = d[k]; shop.said = ''; shop.selling = false; drawShop(); return true;
  }
  function wear(value) { shop.trial[shop.slot] = value; shop.said = ''; drawShop(); }
  function deal(b) {
    if (b.getAttribute('aria-disabled')) return sound('back'); if (b.dataset.deal === 'back') return back();
    sound('ok'); shop.said = ''; b._fn(); drawShop(); if (!document.activeElement.isConnected || document.activeElement === document.body) focus(el.dealButtons.firstChild);      // the button pressed is gone
  }

  function fillSettings() {
    for (const i of el.menu.querySelectorAll('[data-set]')) { const v = G.settings[i.dataset.set]; if (i.type === 'checkbox') i.checked = !!v; else { i.value = v; paintRange(i); } }
    for (const b of el.menu.querySelectorAll('[data-quality]')) b.setAttribute('aria-pressed', String(b.dataset.quality === G.settings.quality));
  }
  function paintRange(i) { const v = Math.round(i.value * 100) + '%'; i.style.setProperty('--v', v); i.nextElementSibling.textContent = v; }

  function fillPause() { const e = G.event; text(el.pauseWhat, e && e.def ? `${e.def.kind || 'Street circuit'}: ${e.def.name}` : 'Free driving'); show(el.pauseRestart, !!e); text(el.pauseRestart, placed(e) ? 'Restart race' : 'Restart event'); show(el.pauseCity, !!e); show(el.pauseEvents, !e); show(el.pauseCrash, !!Replay.last); }

  function fillResults() {
    const ev = G.event || {}, r = ev.result || {}, stats = r.stats || [], rows = r.rows || [], me = rows.find(q => q.you), wide = rows.some(q => q.value !== undefined && q.value !== ''), downs = rows.some(q => q.scraps !== undefined), bill = r.money || [];
    el.medal.className = 'dia big ' + (r.medal || 'none'); text(el.medal, me && placed(ev) ? me.place : r.medal ? MEDALS.indexOf(r.medal) + 1 : '');
    text(el['h-results'], r.headline || 'Finished'); const again = r.record ? (ev.type === 'circuit' ? ' Your best finish here.' : ' New personal best.') : ''; text(el.medalText, (ev.type === 'circuit' && me ? `${ordinal(me.place)} of ${rows.length}, ${ev.def ? ev.def.name : 'street circuit'}` : r.medal ? r.medal[0].toUpperCase() + r.medal.slice(1) + ' medal' : 'No medal this time') + '.' + again);
    el.resStats.replaceChildren(...stats.map(([label, value]) => { const d = make('div'); d.append(make('dt', '', label), make('dd', '', typeof value === 'number' ? number(value) : value)); return d; }));
    const pays = bill.length || r.points || r.opened; show(el.resMoney, !!pays); el.resMoney.replaceChildren(...(pays ? billFor(r, bill) : [])); text(el.resAgain, placed(ev) ? 'Race again' : 'Try again'); show(el.resCrash, !!Replay.last);
    show(el.resRows, !!rows.length); const head = el.resRows.tHead.rows[0].cells; head[3].hidden = !downs; head[4].hidden = !wide; text(head[4], placed(ev) ? 'Time' : 'Result');
    el.resRows.tBodies[0].replaceChildren(...rows.map(q => { const tr = make('tr', q.you ? 'you' : ''), car = CARS[q.car]; const who = make('td', '', q.name); if (q.star) who.append(make('em', '', 'Rival')); tr.append(make('td', '', q.place), who, make('td', '', car ? car.name : q.car || '')); if (downs) tr.append(make('td', 'n', q.scraps || '')); if (wide) tr.append(make('td', 'n', typeof q.value === 'number' ? number(q.value) : q.value === undefined ? '' : q.value)); return tr; }));
  }

  // The money line by line, then what it leaves you with, then points and what they opened.
  function billFor(r, bill) {
    const dl = make('dl'), c = G.career, row = (cls, label, v, bad) => { const d = make('div', cls); d.append(make('dt', '', label), make('dd', bad ? 'bad' : '', v)); dl.append(d); }, news = [];
    for (const [label, n] of bill) row('', label, gain(n), n < 0); if (bill.length) row('total', 'Total', gain(r.total || 0), r.total < 0); row('', 'You now have', money(c.cash), c.cash < 0);
    if (r.points) { row('gap', 'Points', '+' + number(r.points)); row('', 'Points in all', number(c.points)); }
    if (r.opened && CARS[r.opened]) news.push(`The ${CARS[r.opened].name} is now at the dealer.`); if (r.tier) news.push(`Tier ${r.tier} circuits are open.`);
    return [make('h3', '', bill.length ? 'Money' : 'Points'), dl, ...news.map(t => make('p', 'news', t))];
  }

  const sound = kind => bus.emit('ui', { kind });
  function back() {
    if (screen === 'main') return; sound('back');
    if (screen === 'garage' && shop.selling) { shop.selling = false; drawShop(); return focus(el.dealButtons.firstChild); }
    if (screen === 'replays' && doomed !== null) { doomed = null; fillClips(); return focus(items()[0]); }
    if (screen === 'pause') Game.resume(); else if (screen === 'results') Game.free(); else if (parent) open(parent); else { leaveShop(); Game.free(); }
  }
  const act = {
    drive: () => Game.free(), resume: () => Game.resume(), restart: () => Game.restart(), menu: () => Game.menu(), back,
    city: () => Game.free(), crash: () => { if (!Game.replay('play')) sound('back'); },
  };
  function onClick(e) {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.deal) return deal(b); if (d.do !== 'back') sound('ok'); if (clipClick(d)) return;
    if (d.do) act[d.do](); else if (d.go) open(d.go); else if (d.spot) setOut(d.spot); else if (d.hex) wear(d.hex); else if (d.pick !== undefined) wear(shop.slot === 'finish' ? d.pick : +d.pick);
    else if (d.quality) { G.settings.quality = d.quality; Game.apply(); fillSettings(); }
    else if (!peek(b) && (d.car || d.part)) focus(el.dealButtons.firstChild);      // pressing a row that is already showing goes on to its price
  }
  function onInput(e) {
    const i = e.target, k = i.dataset.set;
    if (i.dataset.mix) {      // only the parts that follow the colour are redrawn: replacing the slider would end the drag
      shop.mix[i.dataset.mix] = +i.value; const hex = shop.trial[shop.slot] = toHex(shop.mix); shop.said = ''; tintMixer(i.parentElement);
      for (const b of el.shop.querySelectorAll('[data-hex]')) b.setAttribute('aria-pressed', String(b.dataset.hex === hex)); el.shop.querySelector('[aria-pressed=true] .chip').style.setProperty('--p', hex); drawDeal(); return preview();
    }
    if (!k) return;
    if (i.type === 'checkbox') { G.settings[k] = i.checked; sound('ok'); } else { G.settings[k] = +i.value; paintRange(i); }
    Game.apply();
  }

  // Moves the focus to the closest control in that direction, wrapping at the top and bottom. The controller comes through here too.
  const WAY = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  const early = () => performance.now() - openedAt < (screen === 'results' ? 800 : 100);
  function nav(kind) {
    if (!screen || (kind === 'ok' && early())) return; const now = document.activeElement, all = items(); let list = all;
    if (kind === 'back') return back();
    if (kind === 'ok') { if (list.includes(now)) now.click(); else if (all[0]) focus(all[0]); return; }
    const [vx, vy] = WAY[kind];
    if (vx && now.type === 'range') { now.value = +now.value + vx * now.step; now.dispatchEvent(new Event('input', { bubbles: true })); return sound('move'); }
    const mid = b => { const r = b.getBoundingClientRect(); return [r.left + (vy ? Math.min(r.width / 2, 40) : r.width / 2), r.top + r.height / 2]; };
    let next = null, over = null;
    // Side by side columns: stay in your own going up and down, and cross over to the chosen row of the other.
    const cols = now.closest('.cols'), own = cols && [...cols.children].find(c => c.contains(now));
    if (own) { const y = b => b.getBoundingClientRect().top, mine = all.filter(b => own.contains(b)); list = vy && !mine.some(b => (y(b) - y(now)) * vy > 6) ? all.filter(b => !cols.contains(b)) : mine; if (vx) over = vx > 0 ? own.nextElementSibling : own.previousElementSibling; }
    if (!all.includes(now)) next = all[0];
    else {
      const [x, y] = mid(now); let bd = 1e9;
      for (const b of list) { const [bx, by] = mid(b), dx = bx - x, dy = by - y, along = dx * vx + dy * vy, side = Math.abs(dx * vy) + Math.abs(dy * vx); if (b === now || along < 6 || (vx && side > 12)) continue; const d = along + side * 0.35; if (d < bd) { bd = d; next = b; } }
      if (!next && over) next = over.querySelector('[aria-pressed=true]') || over.querySelector(FOCUS);
      if (!next && vy) next = vy > 0 ? all[0] : all[all.length - 1];
      if (next && vy && next.parentElement !== now.parentElement) next = next.parentElement.querySelector(':scope > [aria-pressed=true]') || next;      // enter a row at its chosen button
    }
    if (!next) return;
    focus(next); sound('move'); peek(next);
  }
  // Runs before the game's own key handler, and keeps menu keys from reaching it (Escape would pause again at once).
  function onKey(e) {
    if (!screen || e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.key === 'Enter' || e.code === 'Space') && (e.repeat || early())) e.preventDefault();      // a press left over from driving must not also press this page's first button
    const kind = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Escape: 'back' }[e.key] || (screen === 'pause' && e.code === 'KeyP' ? 'back' : null);
    e.stopImmediatePropagation(); if (!kind) return;
    e.preventDefault(); if (kind !== 'back' || !e.repeat) nav(kind);
  }

  // ==== state =====================================================================================================
  // menu, free, countdown, event, results or pause; also a menu page by name (events, garage, settings, controls).
  function display(state) {
    driving = state === 'free' || state === 'countdown' || state === 'event';
    if (state === 'menu' || state === 'results') shownFor = undefined;
    if (driving && (state === 'countdown' || G.event !== shownFor)) { clearDrive(); shownFor = G.event; }      // coming back from a pause keeps the messages
    if (state === 'garage') parent = null;      // driven in from the street, so the way out is the street
    show(el.hud, driving); open(driving ? null : state === 'menu' ? 'main' : state);
    if (driving) sizeMap();
  }

  function init() {
    for (const n of document.querySelectorAll('#hud, #menu, #replay, #hud [id], #menu [id], #replay [id]')) el[n.id] = n;
    pen = el.map.getContext('2d', { alpha: false }); bakeMap(); sizeMap(); addEventListener('resize', sizeMap);
    // Asphalt grit for the menu panel: a few thousand specks on a small tile.
    const g = make('canvas'); g.width = g.height = 220; const c = g.getContext('2d'), rnd = seeded(5);
    for (let i = 0; i < 5200; i++) { c.fillStyle = rnd() < 0.5 ? `rgba(255,248,235,${rnd() * 0.09})` : `rgba(0,0,0,${rnd() * 0.28})`; const s = rnd() < 0.85 ? 1 : 2; c.fillRect(rnd() * 220 | 0, rnd() * 220 | 0, s, s); }
    el.menu.style.setProperty('--grit', `url(${g.toDataURL()})`);

    el.menu.addEventListener('click', onClick); el.menu.addEventListener('input', onInput); el.menu.addEventListener('focusin', e => { light(e.target); if (e.target.dataset.spot) showSheet(e.target); }); addEventListener('keydown', onKey, true);
    // One highlight only: the mouse moves the same focus the keys do.
    el.menu.addEventListener('pointermove', e => { const b = e.target.closest('.item, .event'); if (b && b !== document.activeElement) { focus(b, { preventScroll: true }); sound('move'); } });

    el.offerGo.addEventListener('mousedown', e => e.preventDefault()); el.offerGo.addEventListener('click', () => { if (offer) Game.accept(offer); });
    // The replay bar never holds the focus, so Space and Tab keep their meaning there.
    el.replay.addEventListener('mousedown', e => e.preventDefault()); el.replay.addEventListener('click', e => { const b = e.target.closest('button'); if (b) Game.replay(b.dataset.replay); });

    // A replay clears the scene and sends its old wrecks again; none of that is news here.
    bus.on('clear', () => { if (!Replay.on) clearDrive(); }); bus.on('cash', cashLine); bus.on('spot', d => setOffer(d.spot)); bus.on('guide', () => { sinceSlow = 1; });
    bus.on('replay', onReplay); bus.on('clip', d => { text(el.clip, `Replay kept: ${String(d.title).replace(/^Your/, 'your')}. Pause to watch.`); clipT = 4; });
    bus.on('clipsaved', d => { text(el.replaySave, d.ok ? 'Saved' : 'Save'); if (!d.ok) text(el.replayTitle, 'Could not save: this browser has no room for it'); });
    bus.on('lap', d => { if (d.left > 0) announce(d.left === 1 ? 'Last lap' : 'Lap ' + d.lap, lap(d.time) + (d.best && d.lap > 2 ? ', your best' : ''), true, 2.2); });
    const mine = d => d.car && d.car === G.player;
    bus.on('state', d => display(d.paused || (d.paused === undefined && G.paused) ? 'pause' : d.state || G.state));
    bus.on('results', () => { if (screen === 'results') fillResults(); });
    bus.on('countdown', ({ n }) => { show(el.count, true); el.count.classList.toggle('go', !n); el.count.style.setProperty('--n', n); text(el.countN, n || 'GO'); countT = n ? 1.3 : 0.8;
      const q = n === 3 && G.event && G.event.rival; if (q) { const left = q.need - q.wins; announce(q.name + (q.rematch ? ' wants a rematch' : ' is here'), q.rematch || left < 1 ? 'Finish ahead of them again' : `Beat them ${times(left)}${q.wins ? ' more' : ''}`, true, 3.6); }
    });
    bus.on('risk', d => { if (RISK[d.kind]) risk(d.kind, RISK[d.kind], !!HELD[d.kind]); });
    bus.on('secondwind', () => risk('wind', 'Rekindled', false, true));
    bus.on('scrap', d => { if (d.victim && d.by === G.player && d.victim !== G.player) announce(d.victim.name || 'Rival', d.label || HOW[d.how] || 'Scrapped'); });
    bus.on('wreck', d => { if (mine(d) && !Replay.on) wreckBy = d.by && d.by !== d.car && d.by.kind === 'rival' ? d.by.name : ''; });
    bus.on('checkpoint', d => { if (mine(d) && d.left > 0) { const all = (G.event && G.event.stops) || [], s = all[all.length - d.left - 1]; announce(s ? s.name : 'Checkpoint', d.left + ' to go', true); sinceSlow = 1; low = lastShort = 1e9; } });
    bus.on('smash', d => {
      if ((d.car && !mine(d)) || !d.first || !{ snitch: 1, board: 1, gate: 1 }[d.kind]) return;
      const all = { snitch: World.snitches, board: World.boards, gate: World.gates }[d.kind].length, set = G.found && G.found[d.kind], id = d.item && d.item.id;
      const got = set ? set.size + (id && !set.has(id) ? 1 : 0) : 0;                 // counts this one even if it is not in the set yet
      announce({ snitch: 'Snitch smashed', board: 'Signboard', gate: (d.item && d.item.name) || 'Barricade' }[d.kind], got ? `${got} of ${all}` : '', true);
    });
  }

  return { init, update, show: display, pip, nav };
})();
