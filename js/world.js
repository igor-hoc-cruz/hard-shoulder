'use strict';
// Bakes MAP into what the game drives on:
//   heights   one height for every point, so no car can fall through the world
//   walls     a distance field: negative where you can drive, zero at the wall, positive behind it
//   roads     a graph of sampled edges for traffic, rivals, routes, respawns and the minimap
// The wall field is the only wall there is. city.js draws its barriers along the zero line, so what you see is what you hit.

const World = (() => {
  const B = MAP.bounds, W = B.x1 - B.x0, D = B.z1 - B.z0;
  const HS = 4, HX = W / HS + 1, HZ = D / HS + 1;        // height grid: 4 m cells
  const WS = 2, WX = W / WS + 1, WZ = D / WS + 1;        // wall grid: 2 m cells
  const FAR = 40;                                         // wall distances stop counting here
  const STEP = 5;                                         // road sample spacing
  const SEA = -6;                                         // sea bed; the water surface is y = 0

  const height = new Float32Array(HX * HZ), wall = new Float32Array(WX * WZ).fill(FAR);
  const nodes = {}, edges = [], ramps = [], gaps = [], gates = [];

  // ---- road graph --------------------------------------------------------------------------------------------
  for (const id in MAP.nodes) { const [x, z, y] = MAP.nodes[id]; nodes[id] = { id, x, z, y, edges: [] }; }

  // Catmull-Rom through the street's nodes, resampled at even spacing. Height eases between nodes, level at each one.
  function buildEdge(road, i) {
    const N = road.nodes, a = nodes[N[i]], b = nodes[N[i + 1]], cls = MAP.classes[road.cls];
    const p0 = nodes[N[i - 1]] || { x: 2 * a.x - b.x, z: 2 * a.z - b.z }, p3 = nodes[N[i + 2]] || { x: 2 * b.x - a.x, z: 2 * b.z - a.z };
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    // Tangents scaled to this span, so uneven node spacing does not make loops.
    const tan = (p, q) => { const d = Math.hypot(q.x - p.x, q.z - p.z) || 1; return [(q.x - p.x) / d * L, (q.z - p.z) / d * L]; };
    const [m0x, m0z] = tan(p0, b), [m1x, m1z] = tan(a, p3), raw = [];
    for (let k = 0; k <= 200; k++) {
      const t = k / 200, t2 = t * t, t3 = t2 * t, h1 = 2 * t3 - 3 * t2 + 1, h2 = t3 - 2 * t2 + t, h3 = -2 * t3 + 3 * t2, h4 = t3 - t2;
      raw.push([h1 * a.x + h2 * m0x + h3 * b.x + h4 * m1x, h1 * a.z + h2 * m0z + h3 * b.z + h4 * m1z]);
    }
    const cum = [0];
    for (let k = 1; k <= 200; k++) cum[k] = cum[k - 1] + Math.hypot(raw[k][0] - raw[k - 1][0], raw[k][1] - raw[k - 1][1]);
    const len = cum[200], n = Math.max(2, Math.round(len / STEP)) + 1;
    const e = { id: edges.length, a: a.id, b: b.id, name: road.name, cls: road.cls, half: cls.half, verge: cls.verge, lanes: cls.lanes, laneW: cls.laneW,
      traffic: cls.traffic, len, n, step: len / (n - 1), tunnel: !!(road.tunnel && road.tunnel[0] === a.id && road.tunnel[1] === b.id),
      x: new Float32Array(n), z: new Float32Array(n), y: new Float32Array(n), tx: new Float32Array(n), tz: new Float32Array(n) };
    let k = 0;
    for (let j = 0; j < n; j++) {
      const s = Math.min(len, j * e.step);
      while (k < 199 && cum[k + 1] < s) k++;
      const t = (s - cum[k]) / (cum[k + 1] - cum[k] || 1);
      e.x[j] = lerp(raw[k][0], raw[k + 1][0], t); e.z[j] = lerp(raw[k][1], raw[k + 1][1], t); e.y[j] = lerp(a.y, b.y, smooth(0, 1, s / len));
    }
    for (let j = 0; j < n; j++) {
      const p = Math.max(0, j - 1), q = Math.min(n - 1, j + 1), dx = e.x[q] - e.x[p], dz = e.z[q] - e.z[p], d = Math.hypot(dx, dz) || 1;
      e.tx[j] = dx / d; e.tz[j] = dz / d;
    }
    edges.push(e); a.edges.push(e.id); b.edges.push(e.id);
  }
  for (const r of MAP.roads) for (let i = 0; i < r.nodes.length - 1; i++) buildEdge(r, i);
  const edgeOf = key => { const [a, b] = key.split('-'); return edges.find(e => e.a === a && e.b === b); };

  // A point s metres along an edge, lat metres to the right of travel a to b. Returns { x, z, y, tx, tz }.
  // Right of travel (tx, tz) is (-tz, tx) with y up.
  function at(e, s, lat = 0, out = {}) {
    const f = clamp(s / e.step, 0, e.n - 1.0001), i = f | 0, t = f - i, j = Math.min(e.n - 1, i + 1);
    let tx = lerp(e.tx[i], e.tx[j], t), tz = lerp(e.tz[i], e.tz[j], t); const d = Math.hypot(tx, tz) || 1; tx /= d; tz /= d;
    out.x = lerp(e.x[i], e.x[j], t) - tz * lat; out.z = lerp(e.z[i], e.z[j], t) + tx * lat; out.y = lerp(e.y[i], e.y[j], t); out.tx = tx; out.tz = tz;
    return out;
  }

  // Nearest road to a point: { e, s, lat, dist } with dist measured from the asphalt edge (negative = on the road).
  const HC = 40, hash = new Map(), hkey = (x, z) => Math.floor(x / HC) * 4096 + Math.floor(z / HC);
  for (const e of edges) for (let i = 0; i < e.n; i++) { const k = hkey(e.x[i], e.z[i]); if (!hash.has(k)) hash.set(k, []); hash.get(k).push(e, i); }
  function nearest(x, z, ok) {
    let best = null, bd = 1e9, bi = 0;
    for (let r = 1; r <= 6 && !best; r += 2) for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) {
      const l = hash.get(hkey(x + a * HC, z + b * HC)); if (!l) continue;
      for (let k = 0; k < l.length; k += 2) {
        const e = l[k], i = l[k + 1]; if (ok && !ok(e)) continue;
        const d = Math.hypot(e.x[i] - x, e.z[i] - z) - e.half;
        if (d < bd) { bd = d; best = e; bi = i; }
      }
    }
    // Asked for a kind of road and none is close (out on the causeway): look everywhere, so callers always get one.
    if (!best && ok) for (const e of edges) if (ok(e)) for (let i = 0; i < e.n; i++) { const d = Math.hypot(e.x[i] - x, e.z[i] - z) - e.half; if (d < bd) { bd = d; best = e; bi = i; } }
    if (!best) return null;
    const dx = x - best.x[bi], dz = z - best.z[bi], along = dx * best.tx[bi] + dz * best.tz[bi], lat = -dx * best.tz[bi] + dz * best.tx[bi];
    return { e: best, s: clamp(bi * best.step + along, 0, best.len), lat, dist: Math.abs(lat) - best.half };
  }

  // ---- walls -------------------------------------------------------------------------------------------------
  const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
  const box = (x, z, o) => { const dx = Math.abs(x - o.x) - o.w / 2, dz = Math.abs(z - o.z) - o.d / 2; return Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0); };
  const cells = (x0, x1, z0, z1, S, NX, NZ, fn) => {
    for (let j = Math.max(0, Math.ceil((z0 - B.z0) / S)); j <= Math.min(NZ - 1, Math.floor((z1 - B.z0) / S)); j++)
      for (let i = Math.max(0, Math.ceil((x0 - B.x0) / S)); i <= Math.min(NX - 1, Math.floor((x1 - B.x0) / S)); i++) fn(i + j * NX, B.x0 + i * S, B.z0 + j * S);
  };
  // Distance to the segment between samples i and i+1.
  function segDist(e, i, x, z) {
    const ax = e.x[i], az = e.z[i], bx = e.x[i + 1] - ax, bz = e.z[i + 1] - az, t = clamp(((x - ax) * bx + (z - az) * bz) / (bx * bx + bz * bz), 0, 1);
    return Math.hypot(x - ax - bx * t, z - az - bz * t);
  }
  // Scratch space for one road at a time: `tmp` holds the best distance so far, `hit` lists the cells it touched.
  const tmp = new Float32Array(Math.max(WX * WZ, HX * HZ)).fill(1e6), tmpY = new Float32Array(HX * HZ), hit = new Int32Array(WX * WZ); let hits = 0;
  for (const e of edges) {
    const R = e.half + e.verge; hits = 0;
    for (let i = 0; i < e.n - 1; i++) {
      const m = R + FAR / 2, x0 = Math.min(e.x[i], e.x[i + 1]) - m, x1 = Math.max(e.x[i], e.x[i + 1]) + m, z0 = Math.min(e.z[i], e.z[i + 1]) - m, z1 = Math.max(e.z[i], e.z[i + 1]) + m;
      cells(x0, x1, z0, z1, WS, WX, WZ, (c, x, z) => { const d = segDist(e, i, x, z) - R; if (tmp[c] === 1e6) hit[hits++] = c; if (d < tmp[c]) tmp[c] = d; });
    }
    // Rounded joins: corners at a junction open up, so they can be taken fast.
    for (let k = 0; k < hits; k++) { const c = hit[k]; wall[c] = smin(wall[c], tmp[c], e.cls === 'alley' ? 5 : 11); tmp[c] = 1e6; }
  }
  for (const l of MAP.lots) cells(l.x - l.w / 2 - 30, l.x + l.w / 2 + 30, l.z - l.d / 2 - 30, l.z + l.d / 2 + 30, WS, WX, WZ, (c, x, z) => { wall[c] = smin(wall[c], box(x, z, l), 8); });
  const outline = wall.slice();       // walls without the solids, for drawing barriers
  for (const s of MAP.solids) cells(s.x - s.w / 2 - 30, s.x + s.w / 2 + 30, s.z - s.d / 2 - 30, s.z + s.d / 2 + 30, WS, WX, WZ, (c, x, z) => { wall[c] = Math.max(wall[c], -box(x, z, s)); });

  function grid(g, S, NX, NZ, x, z) {
    const fx = clamp((x - B.x0) / S, 0, NX - 1.001), fz = clamp((z - B.z0) / S, 0, NZ - 1.001), i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, c = i + j * NX;
    return (g[c] * (1 - u) + g[c + 1] * u) * (1 - v) + (g[c + NX] * (1 - u) + g[c + NX + 1] * u) * v;
  }
  let live = wall;                    // the walls in force: the open city, or one closed circuit
  const sdf = (x, z) => grid(live, WS, WX, WZ, x, z);
  // Direction away from the drivable area, as a unit vector.
  function wallDir(x, z, out) {
    const e = 1.5; let gx = sdf(x + e, z) - sdf(x - e, z), gz = sdf(x, z + e) - sdf(x, z - e); const d = Math.hypot(gx, gz);
    if (d < 1e-5) { gx = 0; gz = 0; } else { gx /= d; gz /= d; }
    out.x = gx; out.z = gz; return out;
  }

  // Shut every street that is not part of a loop of nodes. `shut` lists the barrier blocks to draw where the city was open.
  // `loop` is the circuit as { legs: [{ e, dir, from }], len }.
  const shut = [], circuit = { loop: null };
  function close(ids) {
    const legs = []; let len = 0;
    ids.forEach((a, i) => { const b = ids[(i + 1) % ids.length], e = edges.find(o => (o.a === a && o.b === b) || (o.a === b && o.b === a)); if (!e) throw new Error(`no road ${a}-${b}`); legs.push({ e, dir: e.a === a ? 1 : -1, from: len }); len += e.len; });
    const w2 = new Float32Array(WX * WZ).fill(FAR), seen = new Set();
    for (const { e } of legs) {
      const R = e.half + e.verge, m = R + FAR / 2; hits = 0;
      for (let i = 0; i < e.n - 1; i++) cells(Math.min(e.x[i], e.x[i + 1]) - m, Math.max(e.x[i], e.x[i + 1]) + m, Math.min(e.z[i], e.z[i + 1]) - m, Math.max(e.z[i], e.z[i + 1]) + m, WS, WX, WZ, (c, x, z) => { const d = segDist(e, i, x, z) - R; if (tmp[c] === 1e6) hit[hits++] = c; if (d < tmp[c]) tmp[c] = d; });
      for (let k = 0; k < hits; k++) { const c = hit[k]; w2[c] = smin(w2[c], tmp[c], 11); tmp[c] = 1e6; seen.add(c); }
    }
    // Never open what the city keeps shut, such as a solid standing in a square.
    for (const c of seen) w2[c] = Math.max(w2[c], wall[c]);
    live = w2; shut.length = 0; const g = {};
    for (const c of seen) {
      if (Math.abs(w2[c]) > 1.2 || wall[c] > -1.5) continue;
      const x0 = B.x0 + (c % WX) * WS, z0 = B.z0 + (c / WX | 0) * WS; wallDir(x0, z0, g); const x = x0 - g.x * w2[c], z = z0 - g.z * w2[c];
      if (shut.some(o => Math.hypot(o.x - x, o.z - z) < 3.3)) continue;
      shut.push({ x, z, y: 0, yaw: Math.atan2(g.x, g.z), w: 3.8 });
    }
    for (const o of shut) o.y = grid(height, HS, HX, HZ, o.x, o.z);
    circuit.loop = { legs, len }; return circuit.loop;
  }
  const open = () => { live = wall; shut.length = 0; circuit.loop = null; };
  // How far round the closed circuit a point is, in metres from the first node.
  function round(x, z) { const L = circuit.loop, q = nearest(x, z, e => L.legs.some(l => l.e === e)), l = L.legs.find(o => o.e === q.e); return l.from + (l.dir > 0 ? q.s : q.e.len - q.s); }

  // ---- heights -----------------------------------------------------------------------------------------------
  // The outer ring, thinned: outside it to the south, west and south-east is sea.
  const ring = [];
  for (const [a, b] of [['W1', 'S0'], ['S0', 'S1'], ['S1', 'S2'], ['S2', 'S3'], ['S3', 'S4'], ['S4', 'S5'], ['S5', 'S6'], ['S6', 'E1'], ['E1', 'E2'], ['E2', 'NE'], ['NE', 'H1'], ['H1', 'H2'], ['H2', 'H3'], ['H3', 'H4'], ['H4', 'H5'], ['H5', 'W1']]) {
    const e = edgeOf(a + '-' + b); for (let i = 0; i < e.n - 1; i += 8) ring.push([e.x[i], e.z[i]]);
  }
  // Ravelin's own ring, and the land either side of the pass, are dry too.
  const ring2 = []; for (const e of edges) if (e.name === 'The Ramparts') for (let i = 0; i < e.n - 1; i += 8) ring2.push([e.x[i], e.z[i]]);
  const inside = (ring, x, z) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i], b = ring[j]; if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const isSea = (x, z) => !inside(ring, x, z) && !inside(ring2, x, z) && (z > 480 || x < -1000 - Math.max(0, -z - 200) * 1.2 || (x > 1100 && z > 260));
  const ridge = (x, z) => Math.sin(x * 0.0061 + 1.3) * Math.cos(z * 0.0079 - 0.4) * 0.5 + Math.sin(x * 0.017 + z * 0.011) * 0.3 + Math.sin(z * 0.031 - x * 0.023) * 0.2;
  // Land away from any road: gentle in town, rising to hills in the north and east.
  const wild = (x, z) => { const up = smooth(-380, -1050, z), side = Math.max(smooth(1180, 1330, x) * (1 - smooth(1420, 1560, x)) * smooth(260, -60, z), smooth(2720, 2880, x) * smooth(420, 100, z)); return lerp(6, 64, smooth(480, -760, z)) + ridge(x, z) * lerp(3, 34, Math.max(up, side)) + up * 34 * smooth(-760, -1100, z) + side * 40; };

  const wsum = new Float32Array(HX * HZ), hsum = new Float32Array(HX * HZ), near = new Float32Array(HX * HZ).fill(1e6), cover = new Uint8Array(HX * HZ);
  const add = (c, d, y) => { const q = 1 + Math.max(0, d) / 4, w = 1 / (q * q * q * q); wsum[c] += w; hsum[c] += w * y; if (d < near[c]) near[c] = d; };
  for (const e of edges) {
    const R = e.half + e.verge, m = R + 90; hits = 0;
    for (let i = 0; i < e.n - 1; i++) cells(Math.min(e.x[i], e.x[i + 1]) - m, Math.max(e.x[i], e.x[i + 1]) + m, Math.min(e.z[i], e.z[i + 1]) - m, Math.max(e.z[i], e.z[i + 1]) + m, HS, HX, HZ, (c, x, z) => {
      const ax = e.x[i], az = e.z[i], bx = e.x[i + 1] - ax, bz = e.z[i + 1] - az, t = clamp(((x - ax) * bx + (z - az) * bz) / (bx * bx + bz * bz), 0, 1), d = Math.hypot(x - ax - bx * t, z - az - bz * t) - R;
      if (tmp[c] === 1e6) hit[hits++] = c;
      if (d < tmp[c]) { tmp[c] = d; tmpY[c] = lerp(e.y[i], e.y[i + 1], t); }
    });
    for (let k = 0; k < hits; k++) { const c = hit[k]; add(c, tmp[c], tmpY[c]); if (e.tunnel && tmp[c] < 60) cover[c] = 1; tmp[c] = 1e6; }
  }
  for (const l of MAP.lots) cells(l.x - l.w / 2 - 60, l.x + l.w / 2 + 60, l.z - l.d / 2 - 60, l.z + l.d / 2 + 60, HS, HX, HZ, (c, x, z) => add(c, box(x, z, l), l.y));
  for (let j = 0, c = 0; j < HZ; j++) for (let i = 0; i < HX; i++, c++) {
    const x = B.x0 + i * HS, z = B.z0 + j * HS, sea = isSea(x, z), d = near[c];
    const base = sea ? SEA : wild(x, z) + (cover[c] ? 26 : 0), k = sea ? smooth(1, 16, d) : cover[c] ? smooth(1, 16, d) : smooth(8, 80, d);
    height[c] = wsum[c] ? lerp(hsum[c] / wsum[c], base, k) : base;
  }
  // Two soft passes take the edge off where roads of different heights meet.
  for (let p = 0; p < 2; p++) {
    const src = height.slice();
    for (let j = 1; j < HZ - 1; j++) for (let i = 1; i < HX - 1; i++) { const c = i + j * HX; if (near[c] < 14) height[c] = (src[c] * 4 + src[c - 1] + src[c + 1] + src[c - HX] + src[c + HX]) / 8; }
  }

  // ---- ramps, open water, barricades ---------------------------------------------------------------------------
  for (const r of MAP.ramps) {
    let { x, z } = r, dx, dz;
    if (r.road) {   // `at` is where the high end stands
      const e = edgeOf(r.road), p = at(e, r.at * e.len, r.side || 0); dx = p.tx * r.dir; dz = p.tz * r.dir; x = p.x - dx * r.len / 2; z = p.z - dz * r.len / 2;
    } else { const a = r.yaw * Math.PI / 180; dx = Math.sin(a); dz = Math.cos(a); }
    ramps.push({ name: r.name, kind: r.kind, x, z, dx, dz, len: r.len, w: r.w, h: r.h, yaw: Math.atan2(dx, dz), y0: grid(height, HS, HX, HZ, x - dx * r.len / 2, z - dz * r.len / 2) });
  }
  for (const g of MAP.gaps) {
    const e = edgeOf(g.road), a = at(e, g.from * e.len), b = at(e, g.to * e.len), len = Math.hypot(b.x - a.x, b.z - a.z);
    gaps.push({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, dx: (b.x - a.x) / len, dz: (b.z - a.z) / len, len, w: (e.half + e.verge) * 2 + 8, edge: e.id });
    e.gap = true;
  }
  for (const e of edges) if (e.cls === 'alley') for (const [s, node] of [[34, e.a], [e.len - 34, e.b]]) { const p = at(e, s); gates.push({ id: 'gate' + gates.length, x: p.x, z: p.z, yaw: Math.atan2(p.tx, p.tz), w: (e.half + e.verge) * 2, edge: e.id, node, name: e.name }); }

  // Lanes left open in each direction where a ramp stands on the road: traffic keeps out of the rest.
  for (const e of edges) e.open = { 1: e.lanes, '-1': e.lanes };
  for (const r of ramps) if (r.kind !== 'bridge') {
    const q = nearest(r.x, r.z), e = q.e; if (q.dist > 0 || !e.lanes) continue;
    for (const d of [1, -1]) for (let k = 0; k < e.open[d]; k++) if (Math.abs((k + 0.5) * e.laneW * d - q.lat) < r.w / 2 + 1.4) e.open[d] = k;
  }

  const inGap = (x, z) => { for (const g of gaps) { const dx = x - g.x, dz = z - g.z; if (Math.abs(dx * g.dx + dz * g.dz) < g.len / 2 && Math.abs(dx * g.dz - dz * g.dx) < g.w / 2) return true; } return false; };
  // Ramp under a point and how high it stands above the ground there, or 0.
  function rampH(x, z) {
    let top = 0;
    for (const r of ramps) {
      const dx = x - r.x, dz = z - r.z; if (dx * dx + dz * dz > 900) continue;
      const a = dx * r.dx + dz * r.dz + r.len / 2; if (a < 0 || a > r.len || Math.abs(dx * r.dz - dz * r.dx) > r.w / 2) continue;
      top = Math.max(top, r.h * a / r.len);
    }
    return top;
  }
  const ground = (x, z) => grid(height, HS, HX, HZ, x, z);                                   // the land itself
  const h = (x, z) => (inGap(x, z) ? SEA : ground(x, z) + rampH(x, z));                      // what a wheel stands on
  // ---- things to smash -----------------------------------------------------------------------------------------
  // snitches: speed cameras on the verge. boards: signboards hanging where a good jump lands. props: street furniture.
  const snitches = [], boards = [], props = [];
  {
    const rnd = seeded(41), clear = (x, z, m) => sdf(x, z) < -m && !rampH(x, z) && !inGap(x, z);
    for (const e of edges) {
      if (e.lanes && e.len > 180 && snitches.length < 36 && e.id % 2 === 0) {
        const side = rnd() < 0.5 ? 1 : -1, s = e.len * lerp(0.35, 0.65, rnd()), p = at(e, s, side * (e.half + e.verge * 0.55));
        if (clear(p.x, p.z, 0.8)) snitches.push({ id: 'snitch' + snitches.length, x: p.x, z: p.z, yaw: Math.atan2(p.tx, p.tz) + (side > 0 ? Math.PI : 0), r: 0.7 });
      }
      if (e.cls !== 'avenue') continue;
      for (let s = 40; s < e.len - 40; s += lerp(9, 24, rnd())) for (const side of [-1, 1]) {
        if (rnd() < 0.45) continue;
        const kind = ['bin', 'bollard', 'planter', 'table', 'sign', 'cone', 'crate', 'bench'][rnd() * 8 | 0], lat = side * (e.half + lerp(1.6, 3.8, rnd())), p = at(e, s, lat);
        if (clear(p.x, p.z, 0.7)) props.push({ id: 'prop' + props.length, kind, x: p.x, z: p.z, yaw: Math.atan2(p.tx, p.tz) + rnd() * 0.5, r: 0.55 });
      }
    }
    for (const r of ramps) if (r.kind !== 'bridge') { const d = r.len / 2 + 15; boards.push({ id: 'board' + boards.length, x: r.x + r.dx * d, z: r.z + r.dz * d, y: r.y0 + r.h + 2.4, yaw: r.yaw, w: r.w + 1, h: 3.4 }); }
  }

  // Surface normal from three heights a car-length apart.
  function normal(x, z, out) {
    const e = 1.1, hx = h(x + e, z) - h(x - e, z), hz = h(x, z + e) - h(x, z - e), nx = -hx, ny = 2 * e, nz = -hz, d = Math.hypot(nx, ny, nz);
    out.x = nx / d; out.y = ny / d; out.z = nz / d; return out;
  }

  // ---- routes ------------------------------------------------------------------------------------------------
  // Shortest way between nodes as [{ e, dir }]. opts.alleys and opts.jumps allow shortcuts; opts.block(e) shuts a road.
  function route(from, to, opts = {}) {
    const dist = { [from]: 0 }, prev = {}, open = new Set([from]);
    while (open.size) {
      let n = null; for (const o of open) if (n === null || dist[o] < dist[n]) n = o;
      open.delete(n); if (n === to) break;
      for (const id of nodes[n].edges) {
        const e = edges[id], m = e.a === n ? e.b : e.a;
        if ((e.cls === 'alley' && !opts.alleys) || (e.gap && !opts.jumps) || (opts.block && opts.block(e))) continue;
        const d = dist[n] + e.len * MAP.classes[e.cls].cost * (opts.vary ? opts.vary(e) : 1);
        if (dist[m] === undefined || d < dist[m]) { dist[m] = d; prev[m] = { e, dir: e.b === m ? 1 : -1, n }; open.add(m); }
      }
    }
    const out = []; for (let n = to; n !== from; n = prev[n].n) { if (!prev[n]) return []; out.unshift({ e: prev[n].e, dir: prev[n].dir }); }
    return out;
  }
  const routeLen = r => r.reduce((s, q) => s + q.e.len, 0);

  const district = (x, z) => { let best = '', bd = 1; for (const d of MAP.districts) { const k = Math.hypot(x - d.x, z - d.z) / d.r; if (k < bd) { bd = k; best = d.name; } } return best; };

  return { B, SEA, HS, HX, HZ, height, WS, WX, WZ, wall, outline, near, nodes, edges, ramps, gaps, gates, snitches, boards, props, edgeOf, at, nearest, sdf, wallDir, close, open, shut, circuit, round, ground, h, rampH, inGap, isSea, normal, route, routeLen, district, grid };
})();
