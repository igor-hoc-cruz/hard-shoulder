'use strict';
// Port Averil as you see it: sky, sea, ground, roads, walls, buildings, landmarks and everything that can be smashed.
// Reads World, never changes it. The walls are drawn on the zero line of World.outline, which is the line cars hit.
//
// How it stays cheap: nearly everything is merged per 256 m chunk and shares one material fed by one painted atlas.
// How it stays grounded: a height field of the whole city (roofs included) is baked once into `shadeTex`. Shaders use it for
// building shadows beyond the shadow map, for dim light at the foot of a street, and for what wet asphalt reflects.

const City = (() => {
  const { B } = World, CS = 256, NX = Math.ceil((B.x1 - B.x0) / CS), NZ = Math.ceil((B.z1 - B.z0) / CS), WX = World.WX, WZ = World.WZ, WS = World.WS;
  const EL = 8 * Math.PI / 180, AZ = 247.5 * Math.PI / 180;            // the sun: height, and compass bearing (west-south-west)
  const sunDir = new THREE.Vector3(Math.sin(AZ) * Math.cos(EL), Math.sin(EL), -Math.cos(AZ) * Math.cos(EL));
  const fogColor = new THREE.Color('#7f9498'), sun = new THREE.DirectionalLight('#ffbb7c', 7);
  const QUALITY = {
    low: { far: 620, near: 170, shadow: 0, trace: 0 },
    medium: { far: 950, near: 180, shadow: 2048, trace: 1 },
    high: { far: 1500, near: 380, shadow: 3072, trace: 1 },
  };
  let Q = QUALITY.medium, scene, renderer, rnd = seeded(1906), stats = {};

  // ---- light and air shared by every shader ----------------------------------------------------------------------
  const f3 = v => `vec3(${v.x.toFixed(5)},${v.y.toFixed(5)},${v.z.toFixed(5)})`;
  const AIR = `
    const vec3 SUN = ${f3(sunDir)};
    float sunSide(vec3 d){ return dot(normalize(d.xz + vec2(1e-5)), normalize(SUN.xz)) * .5 + .5; }
    vec3 haze(vec3 d){ float s = sunSide(d); return mix(vec3(.17,.255,.28), vec3(1.,.47,.18), s*s*s*s*.93 + s*.07); }
    vec3 skyBase(vec3 d){
      float y = max(d.y, 0.), s = sunSide(d), g = max(dot(d, SUN), 0.);
      vec3 mid = mix(vec3(.135,.235,.285), vec3(.5,.33,.2), s*s*s), c = mix(haze(d), mid, smoothstep(0., .2, y));
      c = mix(c, vec3(.05,.115,.17), smoothstep(.12, .8, y));
      return c + vec3(1.,.46,.16) * (pow(g, 8.) * .32 + pow(g, 60.) * .85);
    }`;
  // Haze takes its colour from the direction you look, so it glows toward the sun and matches the sky at the horizon. It is mixed
  // in before tone mapping, like the sky. This edits three's shared chunks: it reaches every fogged material in the game.
  function patchFog() {
    const S = THREE.ShaderChunk;
    S.fog_pars_vertex = '#ifdef USE_FOG\n varying vec3 vFogDir;\n#endif';
    S.fog_vertex = '#ifdef USE_FOG\n vFogDir = transpose(mat3(viewMatrix)) * mvPosition.xyz;\n#endif';
    S.fog_pars_fragment = `#ifdef USE_FOG\n uniform vec3 fogColor; uniform float fogDensity; varying vec3 vFogDir;\n${AIR}\n#ifndef FOGK\n#define FOGK 1.0\n#endif\n#endif`;
    S.fog_fragment = '';
    if (!S.tonemapping_fragment.includes('vFogDir')) S.tonemapping_fragment = `#ifdef USE_FOG
      { float fd = length(vFogDir) * fogDensity * FOGK; gl_FragColor.rgb = mix(gl_FragColor.rgb, haze(vFogDir), 1. - exp(-fd*fd)); }
      #endif\n` + S.tonemapping_fragment;
  }

  const U = { shade: { value: null }, field: { value: null }, tiles: { value: null }, focus: { value: new THREE.Vector4(0, 0, 0, 0) }, trace: { value: 1 }, time: { value: 0 } };
  // Baked building shadow and sky light. Within the shadow map (uFocus.w metres) the real shadows take over.
  const BAKED = `
    uniform sampler2D uShade; uniform vec4 uFocus; varying vec3 vW;
    const vec2 GO = vec2(${B.x0.toFixed(1)},${B.z0.toFixed(1)}), GS = vec2(${(WX * WS).toFixed(1)},${(WZ * WS).toFixed(1)});
    vec4 shadeAt(vec2 p){ return texture2D(uShade, (p - GO + 1.) / GS); }
    const vec3 LAMP = vec3(1.,.6,.26);
    float bakedSun(vec3 n){
      float h = shadeAt(vW.xz + normalize(SUN.xz) * 3.5 + n.xz * 1.6).r - .87, lit = smoothstep(h - .9, h + .9, vW.y);
      // Close by, the baked shadow only adds what stands too far west for the shadow map: places well inside a shadow, never its edge.
      return mix(smoothstep(h - 4., h - 1.6, vW.y), lit, smoothstep(uFocus.w * .8, uFocus.w, distance(vW, uFocus.xyz)));
    }
    float bakedSky(){ return 1. / (1. + max(0., shadeAt(vW.xz).g - vW.y) * .1); }`;
  function shade(m, extra) {
    m.onBeforeCompile = s => {
      s.uniforms.uShade = U.shade; s.uniforms.uFocus = U.focus;
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <fog_vertex>', '#include <fog_vertex>\nvW = (modelMatrix * vec4(transformed, 1.)).xyz;');
      s.fragmentShader = s.fragmentShader.replace('#include <fog_pars_fragment>', '#include <fog_pars_fragment>\n' + BAKED)
        .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace('getDirectionalLightInfo( directionalLight, directLight );', 'getDirectionalLightInfo( directionalLight, directLight ); directLight.color *= bakedSun(inverseTransformDirection(geometryNormal, viewMatrix));'))
        .replace('#include <aomap_fragment>', 'float sky = bakedSky(); reflectedLight.indirectDiffuse *= sky; reflectedLight.indirectSpecular *= sky; { vec3 wn = inverseTransformDirection(geometryNormal, viewMatrix); vec4 lp = shadeAt(vW.xz + wn.xz * 3.); reflectedLight.indirectDiffuse += diffuseColor.rgb * LAMP * min(lp.a, 1.4) * 4.5 * smoothstep(9., 2., vW.y - lp.b); }');
      if (extra) extra(s);
    };
    // Without its own key a material would reuse the program of any other that shares this function's text.
    if (extra) m.customProgramCacheKey = () => extra.toString();
    return m;
  }

  // ---- small geometry kit ------------------------------------------------------------------------------------------
  const cols = new Map();
  // Hex colour, times k, as linear bytes for vertex colours.
  function C(hex, k = 1) {
    const key = hex + k; let c = cols.get(key);
    if (!c) { const t = new THREE.Color(hex); c = [t.r, t.g, t.b].map(v => clamp(Math.round(v * k * 255), 0, 255)); cols.set(key, c); }
    return c;
  }
  const pick = a => a[rnd() * a.length | 0], rr = (a, b) => a + (b - a) * rnd();
  let R = {};                                                              // atlas regions by name: { u0, v0, u1, v1 }
  // Local frame: a runs along t, y is up, o runs along n, which faces the viewer. Seen from n, a grows to the right.
  const F = { x: 0, y: 0, z: 0, tx: 1, tz: 0 };
  const frame = (x, y, z, nx, nz) => { F.x = x; F.y = y; F.z = z; F.tx = nz; F.tz = -nx; };
  const fx = (a, o) => F.x + F.tx * a - F.tz * o, fz = (a, o) => F.z + F.tz * a + F.tx * o;

  class Batch {
    constructor(n = 1024) { this.n = 0; this.m = 0; this.P = new Float32Array(n * 3); this.N = new Int8Array(n * 4); this.T = new Float32Array(n * 2); this.K = new Uint8Array(n * 4); this.I = new Uint32Array(n * 2); }
    room(v, i) {
      const g = (A, need) => { if (A.length >= need) return A; const b = new A.constructor(Math.max(need, A.length * 2)); b.set(A); return b; };
      this.P = g(this.P, (this.n + v) * 3); this.N = g(this.N, (this.n + v) * 4); this.T = g(this.T, (this.n + v) * 2); this.K = g(this.K, (this.n + v) * 4); this.I = g(this.I, this.m + i);
    }
    v(x, y, z, nx, ny, nz, u, v, c, a = 255) {
      const n = this.n; this.P[n * 3] = x; this.P[n * 3 + 1] = y; this.P[n * 3 + 2] = z; this.N[n * 4] = nx * 127; this.N[n * 4 + 1] = ny * 127; this.N[n * 4 + 2] = nz * 127;
      this.T[n * 2] = u; this.T[n * 2 + 1] = v; this.K[n * 4] = c[0]; this.K[n * 4 + 1] = c[1]; this.K[n * 4 + 2] = c[2]; this.K[n * 4 + 3] = a; return this.n++;
    }
    idx(a, b, c) { this.I[this.m++] = a; this.I[this.m++] = b; this.I[this.m++] = c; }
    // Corners anticlockwise as seen: bottom left, bottom right, top right, top left.
    quad(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, c, r = R.plain, a0 = 255, a1 = a0) {
      let nx = (by - ay) * (dz - az) - (bz - az) * (dy - ay), ny = (bz - az) * (dx - ax) - (bx - ax) * (dz - az), nz = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
      if (nx * nx + ny * ny + nz * nz < 1e-9) { nx = (cy - by) * (dz - bz) - (cz - bz) * (dy - by); ny = (cz - bz) * (dx - bx) - (cx - bx) * (dz - bz); nz = (cx - bx) * (dy - by) - (cy - by) * (dx - bx); }
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; this.room(4, 6);
      const i = this.v(ax, ay, az, nx, ny, nz, r.u0, r.v0, c, a0); this.v(bx, by, bz, nx, ny, nz, r.u1, r.v0, c, a0); this.v(cx, cy, cz, nx, ny, nz, r.u1, r.v1, c, a1); this.v(dx, dy, dz, nx, ny, nz, r.u0, r.v1, c, a1);
      this.idx(i, i + 1, i + 2); this.idx(i, i + 2, i + 3);
    }
    // The same, with corners given in the local frame as (a, y, o).
    lq(a1, y1, o1, a2, y2, o2, a3, y3, o3, a4, y4, o4, c, r) { this.quad(fx(a1, o1), F.y + y1, fz(a1, o1), fx(a2, o2), F.y + y2, fz(a2, o2), fx(a3, o3), F.y + y3, fz(a3, o3), fx(a4, o4), F.y + y4, fz(a4, o4), c, r); }
    // Box in the local frame. faces: 1 front, 2 back, 4 left, 8 right, 16 top, 32 bottom.
    box(a0, a1, y0, y1, o0, o1, c, r = R.plain, faces = 31, top = R.plain) {
      if (faces & 1) this.lq(a0, y0, o1, a1, y0, o1, a1, y1, o1, a0, y1, o1, c, r);
      if (faces & 2) this.lq(a1, y0, o0, a0, y0, o0, a0, y1, o0, a1, y1, o0, c, r);
      if (faces & 4) this.lq(a0, y0, o0, a0, y0, o1, a0, y1, o1, a0, y1, o0, c, r);
      if (faces & 8) this.lq(a1, y0, o1, a1, y0, o0, a1, y1, o0, a1, y1, o1, c, r);
      if (faces & 16) this.lq(a0, y1, o1, a1, y1, o1, a1, y1, o0, a0, y1, o0, c, top);
      if (faces & 32) this.lq(a0, y0, o0, a1, y0, o0, a1, y0, o1, a0, y0, o1, c, top);
    }
    // Turned shape: prof is [[radius, y], ...] from the bottom up.
    lathe(x, y, z, prof, seg, c, r = R.plain) {
      this.room(prof.length * (seg + 1), prof.length * seg * 6); const s = this.n;
      for (let k = 0; k < prof.length; k++) {
        const p = prof[Math.max(0, k - 1)], q = prof[Math.min(prof.length - 1, k + 1)], dr = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dr, dy) || 1, v = lerp(r.v0, r.v1, k / (prof.length - 1));
        for (let j = 0; j <= seg; j++) { const a = j / seg * TAU, cx = Math.sin(a), cz = Math.cos(a); this.v(x + cx * prof[k][0], y + prof[k][1], z + cz * prof[k][0], cx * dy / l, -dr / l, cz * dy / l, lerp(r.u0, r.u1, j / seg), v, c); }
      }
      for (let k = 0; k < prof.length - 1; k++) for (let j = 0; j < seg; j++) { const i = s + k * (seg + 1) + j; this.idx(i, i + 1, i + seg + 2); this.idx(i, i + seg + 2, i + seg + 1); }
    }
    tube(x, z, y0, y1, r0, r1, seg, c, r, cap = true) { this.lathe(x, 0, z, [[r0, y0], [r1, y1]], seg, c, r); if (cap && r1 > 0.05) this.lathe(x, 0, z, [[r1, y1], [0, y1 + 0.001]], seg, c); }
    // Square bar between two points in the world.
    bar(x0, y0, z0, x1, y1, z1, w, c, r = R.plain) {
      let dx = x1 - x0, dy = y1 - y0, dz = z1 - z0; const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
      let ux = Math.abs(dy) > 0.9 ? 1 : dz, uy = 0, uz = Math.abs(dy) > 0.9 ? 0 : -dx; const m = Math.hypot(ux, uz) || 1; ux *= w / 2 / m; uz *= w / 2 / m;
      const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux, k = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
      for (let i = 0; i < 4; i++) {
        const [p, q] = k[i], [s, t] = k[(i + 1) % 4], ax = ux * p + vx * q, ay = uy * p + vy * q, az = uz * p + vz * q, bx = ux * s + vx * t, by = uy * s + vy * t, bz = uz * s + vz * t;
        this.quad(x0 + ax, y0 + ay, z0 + az, x0 + bx, y0 + by, z0 + bz, x1 + bx, y1 + by, z1 + bz, x1 + ax, y1 + ay, z1 + az, c, r);
      }
    }
    // Pulls a profile [[o, y], ...] along points; nrm are mitred normals facing the viewer, y0(i) the height under each point.
    sweep(pts, nrm, prof, y0, c, r = R.plain, uLen = 0) {
      let u = r.u0;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1], na = nrm[i], nb = nrm[i + 1], ya = y0(i), yb = y0(i + 1), u1 = uLen ? u + Math.hypot(b[0] - a[0], b[1] - a[1]) / uLen : r.u1;
        for (let k = 0; k < prof.length - 1; k++) {
          const [o0, h0] = prof[k], [o1, h1] = prof[k + 1];
          this.quad(a[0] + na[0] * o0, ya + h0, a[1] + na[1] * o0, b[0] + nb[0] * o0, yb + h0, b[1] + nb[1] * o0, b[0] + nb[0] * o1, yb + h1, b[1] + nb[1] * o1, a[0] + na[0] * o1, ya + h1, a[1] + na[1] * o1, c, uLen ? { u0: u, u1, v0: r.v0, v1: r.v1 } : r);
        }
        if (uLen) u = u1;
      }
    }
    // Flat polygon at height y, facing up.
    poly(pts, y, c, r = R.plain, scale = 0) {
      const v2 = pts.map(p => new THREE.Vector2(p[0], p[1])), tri = THREE.ShapeUtils.triangulateShape(v2, []); this.room(pts.length, tri.length * 3); const s = this.n;
      for (const p of pts) this.v(p[0], y, p[1], 0, 1, 0, r.u0, r.v0, c);
      for (const [a, b, d] of tri) { const A = pts[a], P = pts[b], D = pts[d], w = (P[0] - A[0]) * (D[1] - A[1]) - (P[1] - A[1]) * (D[0] - A[0]); if (w < 0) this.idx(s + a, s + b, s + d); else this.idx(s + a, s + d, s + b); }
    }
    geometry() {
      const g = new THREE.BufferGeometry(), n = this.n;
      g.setAttribute('position', new THREE.BufferAttribute(this.P.slice(0, n * 3), 3)); g.setAttribute('normal', new THREE.BufferAttribute(this.N.slice(0, n * 4), 4, true));
      g.setAttribute('uv', new THREE.BufferAttribute(this.T.slice(0, n * 2), 2)); g.setAttribute('color', new THREE.BufferAttribute(this.K.slice(0, n * 4), 4, true));
      g.setIndex(new THREE.BufferAttribute(n < 65536 ? new Uint16Array(this.I.subarray(0, this.m)) : this.I.slice(0, this.m), 1)); g.computeBoundingSphere(); return g;
    }
  }

  // Normals of a polyline facing its viewer (n = (-tz, tx)), stretched at corners so offsets keep their distance.
  function normals(pts) {
    const seg = []; for (let i = 0; i < pts.length - 1; i++) { const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1], l = Math.hypot(dx, dz) || 1; seg.push([-dz / l, dx / l]); }
    return pts.map((_, i) => { const a = seg[Math.max(0, i - 1)], b = seg[Math.min(seg.length - 1, i)], x = a[0] + b[0], z = a[1] + b[1], k = 2 / Math.max(0.6, x * x + z * z); return [x * k, z * k]; });
  }
  // Drops points that stray less than tol from the line (Douglas-Peucker), but keeps one at least every `max` metres.
  function simplify(p, tol, max = 1e9) {
    const keep = [0], rec = (a, b) => {
      let w = 0, k = -1; const [ax, az] = p[a], dx = p[b][0] - ax, dz = p[b][1] - az, l = Math.hypot(dx, dz) || 1e-6;
      for (let i = a + 1; i < b; i++) { const d = l < 0.01 ? Math.hypot(p[i][0] - ax, p[i][1] - az) : Math.abs((p[i][0] - ax) * dz - (p[i][1] - az) * dx) / l; if (d > w) { w = d; k = i; } }
      if (w > tol) { rec(a, k); rec(k, b); } else if (l > max && b - a > 1) { const m = (a + b) >> 1; rec(a, m); rec(m, b); } else keep.push(b);
    };
    rec(0, p.length - 1); return keep.map(i => p[i]);
  }

  // ---- chunks: one batch per tier and 256 m square ---------------------------------------------------------------------
  const TIERS = ['base', 'mid', 'detail', 'smash', 'marks', 'wear', 'leaf']; let bins = {};
  const chunkOf = (x, z) => clamp((x - B.x0) / CS | 0, 0, NX - 1) + clamp((z - B.z0) / CS | 0, 0, NZ - 1) * NX;
  const bin = (tier, x, z) => { const k = chunkOf(x, z), t = bins[tier]; return t[k] || (t[k] = new Batch()); };

  // ---- painted atlas ----------------------------------------------------------------------------------------------------
  // Storeys are full-width bands that repeat sideways: 8 bays of 3.2 m across, 64 to 80 pixels per metre. `m` packs height (red),
  // roughness (green) and metal (blue), so one texture feeds bump, roughness and metalness. `e` holds lit windows, at half size.
  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  function paintAtlas() {
    const W = 2048, H = 6144, BAY = W / 8, r = seeded(77), cc = canvas(W, H), cm = canvas(W, H), ce = canvas(W / 2, H / 2), c = cc.getContext('2d'), m = cm.getContext('2d'), e = ce.getContext('2d');
    e.fillStyle = '#000'; e.fillRect(0, 0, W, H); e.scale(0.5, 0.5); m.fillStyle = 'rgb(128,200,0)'; m.fillRect(0, 0, W, H);
    // One rectangle on all three: colour, height, roughness, metal, glow.
    const P = (x, y, w, h, col, ht = 128, ro = 200, me = 0, glow) => { c.fillStyle = col; c.fillRect(x, y, w, h); m.fillStyle = `rgb(${ht},${ro},${me})`; m.fillRect(x, y, w, h); if (glow) { e.fillStyle = glow; e.fillRect(x, y, w, h); } };
    const grey = (v, a = 1) => `rgba(${v},${v},${v},${a})`;
    let y0 = 0; R = {};
    const band = (name, h, fn) => { fn(y0, h); R[name] = { u0: 0, u1: 1, v0: 1 - (y0 + h - 2) / H, v1: 1 - (y0 + 2) / H }; y0 += h; };

    const ashlar = (y, h, course, block, base) => {
      P(0, y, W, h, base, 120, 205);
      for (let j = 0, q = 0; j < h; j += course, q++) for (let x = -(q % 2) * block / 2; x < W; x += block) { const t = 226 + r() * 26 | 0; P(x + 1, y + j + 1, block - 2, course - 2, `rgb(${t},${t - 5},${t - 16})`, 134, 195 + r() * 30 | 0); }
    };
    const bricks = (y, h, tone) => {
      const bw = 16, bh = 7; P(0, y, W, h, tone[0], 118, 220);
      for (let j = 0, q = 0; j < h; j += bh, q++) for (let x = -(q % 2) * bw / 2; x < W; x += bw) { c.fillStyle = tone[1 + (r() * (tone.length - 1) | 0)]; c.fillRect(x, y + j, bw - 1, bh - 1); m.fillStyle = `rgb(${132 + r() * 8 | 0},215,0)`; m.fillRect(x, y + j, bw - 1, bh - 1); }
    };
    const stucco = (y, h) => { P(0, y, W, h, '#efeae0', 128, 210); for (let i = 0; i < 260; i++) { c.fillStyle = `rgba(${r() < 0.5 ? '120,112,96' : '255,252,244'},${0.04 + r() * 0.05})`; c.fillRect(r() * W, y + r() * h, 30 + r() * 160, 4 + r() * 30); } };
    // Glass with a hint of sky, curtains, and now and then a lamp inside.
    const glass = (x, y, w, h, lit) => {
      const g = c.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, '#7d929a'); g.addColorStop(0.5, '#3c4c54'); g.addColorStop(1, '#1f2a30'); c.fillStyle = g; c.fillRect(x, y, w, h);
      m.fillStyle = 'rgb(96,22,150)'; m.fillRect(x, y, w, h);
      if (r() < 0.55) { c.fillStyle = `rgba(226,216,196,${0.35 + r() * 0.3})`; const k = w * (0.16 + r() * 0.12); c.fillRect(x, y, k, h); c.fillRect(x + w - k, y, k, h); }
      if (lit) { const l = e.createLinearGradient(0, y, 0, y + h); l.addColorStop(0, '#ffb45c'); l.addColorStop(1, '#8a4a1c'); e.fillStyle = l; e.fillRect(x, y, w, h); c.fillStyle = 'rgba(255,196,120,.55)'; c.fillRect(x, y, w, h); }
    };
    const stain = (x, y, w, h) => { const g = c.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, 'rgba(60,56,46,.28)'); g.addColorStop(1, 'rgba(60,56,46,0)'); c.fillStyle = g; c.fillRect(x, y, w, h); };
    // A sash window centred on cx: surround, reveal, panes, sill.
    const sash = (cx, y, w, h, o = {}) => {
      const x = cx - w / 2, s = o.sur ?? 12, fr = o.frame || '#f1eee4', cols2 = o.cols || 2, rows = o.rows || 2, st = o.stone || '#f4efe2';
      if (s) P(x - s, y - s * (o.head || 1.4), w + 2 * s, h + s * (o.head || 1.4), st, 176, 190);
      P(x, y, w, h, '#23282a', 70, 200); P(x + 3, y + 5, w - 6, h - 6, fr, 104, 120);
      const pw = (w - 10 - (cols2 - 1) * 4) / cols2, ph = (h - 13 - (rows - 1) * 5) / rows, lit = r() < (o.lit ?? 0.34);
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols2; i++) glass(x + 5 + i * (pw + 4), y + 8 + j * (ph + 5), pw, ph, lit);
      c.fillStyle = 'rgba(20,24,26,.35)'; c.fillRect(x, y, w, 7);
      if (o.sill !== 0) { P(x - s - 5, y + h, w + 2 * s + 10, 10, st, 214, 190); c.fillStyle = 'rgba(30,30,28,.4)'; c.fillRect(x - s - 5, y + h + 10, w + 2 * s + 10, 4); stain(x - s, y + h + 14, w + 2 * s, 40); }
    };
    const eachBay = fn => { for (let i = 0; i < 8; i++) fn((i + 0.5) * BAY, i); };

    band('ashlar', 224, (y, h) => { ashlar(y, h, 28, 128, '#c9c1ae'); eachBay(cx => { sash(cx, y + 46, 84, 134, { sur: 14, head: 1.7 }); P(cx - 9, y + 20, 18, 26, '#fbf6ea', 220, 190); }); });
    band('brick', 224, (y, h) => { bricks(y, h, ['#8d7f72', '#9a5a41', '#8e4e38', '#a5654a', '#7f4532', '#96573f']); eachBay(cx => sash(cx, y + 48, 80, 130, { sur: 0 })); eachBay(cx => { P(cx - 52, y + 28, 104, 20, '#ddd2bc', 190, 195); }); });
    band('plaster', 224, (y, h) => { stucco(y, h); eachBay((cx, i) => { sash(cx, y + 44, 74, 142, { sur: 7, cols: 2, rows: 3 }); const sh = ['#4f6b63', '#4f6b63', '#5b6f78', '#4f6b63'][i % 4]; for (const s of [-1, 1]) { const x = cx + s * 63 - 19; P(x, y + 44, 38, 142, sh, 170, 150); for (let k = 0; k < 15; k++) { c.fillStyle = 'rgba(12,20,20,.34)'; c.fillRect(x + 4, y + 50 + k * 9, 30, 3); } } }); });
    band('hotel', 224, (y, h) => { stucco(y, h); eachBay(cx => { sash(cx, y + 22, 104, 186, { sur: 12, head: 0.9, rows: 3, cols: 2, sill: 0, lit: 0.42 }); P(cx - BAY / 2 - 8, y, 16, h, '#faf5ea', 178, 190); }); });
    band('office', 224, (y, h) => { P(0, y, W, h, '#d8d0bf', 128, 190); eachBay(cx => { P(cx - 100, y + 150, 200, 74, '#5f8a7c', 110, 120, 90); for (let k = 0; k < 9; k++) P(cx - 92 + k * 21, y + 158, 5, 58, '#7ba697', 150, 110, 90); sash(cx, y + 14, 200, 136, { sur: 0, cols: 4, rows: 2, frame: '#2f3a3a', sill: 0, lit: 0.36 }); P(cx - BAY / 2 - 26, y, 52, h, '#e6dfcf', 205, 195); P(cx - BAY / 2 - 3, y, 6, h, '#c2b9a5', 165, 195); }); });
    band('ware', 224, (y, h) => { bricks(y, h, ['#6d6259', '#7c4836', '#6f3f30', '#875140', '#64392c']); eachBay(cx => {
      const w = 128, x = cx - w / 2, t = y + 50; c.fillStyle = '#51372c'; m.fillStyle = 'rgb(180,205,0)'; for (const g of [c, m]) { g.beginPath(); g.ellipse(cx, t + 30, w / 2 + 14, 46, 0, Math.PI, 0); g.lineTo(cx + w / 2 + 14, t + 40); g.lineTo(x - 14, t + 40); g.fill(); }
      const lit = r() < 0.26; c.save(); m.save(); e.save(); for (const g of [c, m, e]) { g.beginPath(); g.ellipse(cx, t + 30, w / 2, 32, 0, Math.PI, 0); g.lineTo(cx + w / 2, t + 130); g.lineTo(x, t + 130); g.closePath(); g.clip(); }
      P(x, t - 10, w, 150, '#2c3532', 80, 130); for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) glass(x + 4 + i * 25, t - 4 + j * 27, 21, 23, lit); c.restore(); m.restore(); e.restore(); P(x - 10, t + 130, w + 20, 10, '#a99b88', 205, 200); }); });
    // Shop units are two bays wide. Names are painted on the fascia.
    const shops = [['PELL & DAUGHTER', '#1f3b36', '#e8d9a8'], ['The Brass Kettle', '#5a2420', '#f0dcae'], ['ODDFELLOW UMBRELLAS', '#20262b', '#e9e2d0'], ['Marrow Books', '#2c4757', '#f1e6c8'],
      ['H. QUILL  STATIONER', '#e4dbc4', '#2a2a28'], ['Cantle Bakery', '#7a4a22', '#f6e7c1'], ['VOSS  WATCHES', '#16191b', '#d9b65c'], ['LAMPREY RECORDS', '#b5552a', '#fff3da'],
      ['Tide Table Café', '#3f6a6a', '#fbf2dc'], ['WICK  HARDWARE', '#39452c', '#efe2b8'], ['Dr Mole, Optician', '#e9e3d3', '#7a2320'], ['GULL & ANCHOR', '#2a2f52', '#ecd79a'],
      ['SPRAT & SONS  FISH', '#d8e0da', '#1f4f5c'], ['Bellwether Hats', '#5b3a4a', '#f0dcc8'], ['ORRERY  FORTUNES', '#23304a', '#e9c77a'], ['Thistle & Rue, Florists', '#6f7f56', '#fbf4dc']];
    // What each window shows, drawn in colour and as a dark shape against the lamp behind.
    const both = (col, fn) => { for (const g of [c, e]) { g.fillStyle = g.strokeStyle = g === c ? col : 'rgba(20,10,4,.78)'; g.beginPath(); fn(g); } }, box = (x, y, w, h, col) => both(col, g => g.fillRect(x, y, w, h)), ball = (x, y, a, b, col, s = 0, t = TAU) => both(col, g => { g.ellipse(x, y, a, b, 0, s, t); g.fill(); }), poly = (col, ...p) => both(col, g => { for (let i = 0; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.fill(); }), wire = (col, w, fn) => both(col, g => { g.lineWidth = w; fn(g); g.stroke(); });
    const row = (n, x, w, fn) => { for (let i = 0; i < n; i++) fn(x + (i + 0.5) * w / n, i); }, of = a => a[r() * a.length | 0], EARTH = ['#8a3c2c', '#2f4a4a', '#6a5238', '#c9b68c', '#3d5068', '#7a6a3a'];
    const goods = [
      (x, y, w) => row(4, x, w, (q, i) => { const k = EARTH[i]; ball(q, y - 74, 7, 8, '#cdb594'); poly(k, q - 13, y - 64, q + 13, y - 64, q + 8, y - 42, q + 24, y - 6, q - 24, y - 6, q - 8, y - 42); box(q - 1.5, y - 8, 3, 8, '#3a2c22'); }),
      (x, y, w) => { box(x, y - 48, w, 3, '#3a2c22'); for (const h of [0, 48]) row(5, x, w, (q, i) => { ball(q, y - h - 13, 15, 13, i % 2 ? '#c98a3c' : '#a8602c'); box(q - 3, y - h - 31, 6, 6, '#6a3a1c'); poly('#a8602c', q + 11, y - h - 14, q + 26, y - h - 26, q + 27, y - h - 21, q + 13, y - h - 6); wire('#3a2c22', 3, g => g.arc(q, y - h - 24, 12, Math.PI, 0)); }); },
      (x, y, w) => { row(4, x, w, (q, i) => { ball(q, y - 50, 27, 25, of(EARTH), Math.PI, TAU); wire('#2a2018', 3, g => { g.moveTo(q, y - 50); g.lineTo(q, y - 14); g.arc(q - 6, y - 14, 6, 0, Math.PI); }); }); row(9, x, w, q => poly(of(EARTH), q - 3, y, q + 3, y, q + 1 + r() * 6, y - 30)); },
      (x, y, w) => { for (const h of [0, 34, 68]) { box(x, y - h - 3, w, 3, '#4d3b28'); for (let q = x + 3; q < x + w - 10;) { const t = 4 + r() * 7, b = 18 + r() * 11; if (r() < 0.9) box(q, y - h - 3 - b, t, b, of(EARTH)); q += t + 1; } } },
      (x, y, w) => { row(5, x, w, (q, i) => { box(q - 17, y - 62 + (i % 2) * 8, 32, 42, '#efe6cf'); for (let k = 0; k < 4; k++) box(q - 11, y - 54 + (i % 2) * 8 + k * 8, 20, 2, '#6a6458'); }); row(8, x, w, q => box(q - 5, y - 12, 10, 12, of(EARTH))); },
      (x, y, w) => { for (const h of [0, 30, 60]) { box(x + h * 0.5, y - h - 3, w - h, 3, '#8a6a42'); row(6 - h / 30, x + h * 0.5, w - h, (q, i) => (i + h) % 2 ? ball(q, y - h - 11, 17, 9, '#b8743a') : ball(q, y - h - 12, 11, 10, '#d9a560')); } },
      (x, y, w) => { row(3, x, w, (q, i) => { ball(q, y - 58, 21, 21, '#3a2c22'); c.fillStyle = '#f4ead0'; c.beginPath(); c.arc(q, y - 58, 17, 0, TAU); c.fill(); e.fillStyle = '#e0a868'; e.beginPath(); e.arc(q, y - 58, 17, 0, TAU); e.fill(); wire('#1a1410', 2.5, g => { g.moveTo(q, y - 58); g.lineTo(q, y - 71); g.moveTo(q, y - 58); g.lineTo(q + 6 - i * 6, y - 51); }); }); row(9, x, w, q => ball(q, y - 11, 6, 9, '#c9a25a')); },
      (x, y, w) => { for (const h of [22, 68]) row(5, x, w, (q, i) => { if ((i + h) % 3) { box(q - 20, y - h - 19, 38, 38, of(EARTH)); ball(q, y - h, 14, 14, '#141414'); ball(q, y - h, 5, 5, '#d8a860'); } else ball(q, y - h, 19, 19, '#141414'); }); },
      (x, y, w) => { row(3, x, w, (q, i) => { box(q - 16, y - 30, 32, 3, '#4d3b28'); box(q - 2, y - 27, 4, 27, '#4d3b28'); for (const k of i === 1 ? [1] : [-1, 1]) { ball(q + k * 26, y - 62, 8, 9, '#5a4334'); poly(of(EARTH), q + k * 15, y - 24, q + k * 17, y - 48, q + k * 26, y - 54, q + k * 36, y - 46, q + k * 37, y, q + k * 18, y); } ball(q, y - 34, 5, 5, '#efe6cf'); }); },
      (x, y, w) => { box(x, y - 92, w, 3, '#3a3228'); row(6, x, w, (q, i) => { if (i % 2) { poly('#8d9a9c', q - 13, y - 82, q + 13, y - 82, q + 9, y - 56, q - 9, y - 56); wire('#3a3228', 2, g => g.arc(q, y - 82, 12, Math.PI, 0)); } else { box(q - 2, y - 90, 4, 44, '#7a5a34'); box(q - 11, y - 50, 22, 9, '#5a6468'); } }); row(5, x, w, q => box(q - 15, y - 14 - r() * 18, 30, 34, of(EARTH))); },
      (x, y, w) => { wire('#7a2320', 6, g => { g.arc(x + w * 0.36, y - 56, 26, 0, TAU); g.moveTo(x + w * 0.64 + 26, y - 56); g.arc(x + w * 0.64, y - 56, 26, 0, TAU); g.moveTo(x + w * 0.36 + 26, y - 60); g.lineTo(x + w * 0.64 - 26, y - 60); }); row(7, x, w, q => box(q - 9, y - 9, 18, 9, '#cfc6b0')); },
      (x, y, w) => { for (const h of [0, 44]) { box(x, y - h - 3, w, 3, '#4d3b28'); row(13, x, w, q => { const k = of(['#3f6a3a', '#7a4a1c', '#8a2c22', '#c9a25a']); box(q - 4, y - h - 25, 8, 22, k); box(q - 1.5, y - h - 35, 3, 11, k); }); } },
      (x, y, w) => { poly('#cfdcdc', x, y, x + w, y, x + w, y - 12, x, y - 40); for (let k = 0; k < 9; k++) { const q = x + 24 + (k % 5) * (w - 40) / 5 + (k > 4 ? 14 : 0), h = y - (k > 4 ? 34 : 14); ball(q, h, 16, 6, k % 3 ? '#8fa3aa' : '#c9785a'); poly('#7a8f96', q + 13, h, q + 23, h - 6, q + 23, h + 6); } },
      (x, y, w) => row(6, x, w, (q, i) => { const h = i % 2 ? 58 : 26; box(q - 1.5, y - h, 3, h, '#3a2c22'); const k = of(EARTH); ball(q, y - h, 21, 5, k); if (i % 3) ball(q, y - h, 13, 15, k, Math.PI, TAU); else box(q - 11, y - h - 24, 22, 24, k); }),
      (x, y, w) => { poly('#5a2638', x, y - 102, x + w * 0.3, y - 102, x + w * 0.1, y - 30, x + w * 0.14, y, x, y); poly('#5a2638', x + w, y - 102, x + w * 0.7, y - 102, x + w * 0.9, y - 30, x + w * 0.86, y, x + w, y); ball(x + w / 2, y - 36, 25, 25, '#b8cdd2'); box(x + w / 2 - 20, y - 12, 40, 12, '#6a4a24'); for (let k = 0; k < 5; k++) { const q = x + w * (0.34 + k * 0.08), t = y - 82 + (k % 2) * 10; poly('#e9c77a', q, t - 6, q + 3, t, q, t + 6, q - 3, t); } },
      (x, y, w) => { for (let k = 0; k < 11; k++) { const q = x + 14 + k * (w - 28) / 10, h = 20 + (k * 37 % 5) * 9; poly('#a8583a', q - 9, y - 16, q + 9, y - 16, q + 6, y, q - 6, y); for (let j = 0; j < 9; j++) ball(q + (r() - 0.5) * 26, y - 16 - r() * h, 6, 5, j % 3 ? '#4c6a34' : of(['#d9584a', '#e9c24a', '#e8dcd0', '#c878a0'])); } },
    ];
    const shopBand = k => (y, h) => { ashlar(y, h, 28, 128, '#b9b09c'); for (let i = 0; i < 4; i++) {
      const x = i * BAY * 2, w = BAY * 2, [name, col, ink] = shops[k * 4 + i]; P(x + 10, y + 26, w - 20, h - 26, col, 150, 110);
      P(x + 14, y + 30, w - 28, 40, col, 190, 90); c.strokeStyle = ink; c.lineWidth = 1.5; c.strokeRect(x + 22, y + 35, w - 44, 30); c.fillStyle = ink; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = /[a-z]/.test(name) ? 'italic 600 27px Georgia' : '600 23px Georgia'; c.fillText(name, x + w / 2, y + 51, w - 60);
      const door = i % 2 ? x + 34 : x + w - 124, win = i % 2 ? x + 140 : x + 30, ww = w - 170;
      P(door, y + 78, 90, h - 78, '#14191a', 90, 140); glass(door + 12, y + 88, 66, 100, r() < 0.5); P(door + 6, y + 194, 78, 26, col, 150, 110);
      P(win, y + 78, ww, 112, '#12181a', 80, 60); const lit = r() < 0.9; glass(win + 5, y + 83, ww - 10, 102, false);
      if (lit) { const g = e.createLinearGradient(0, y + 83, 0, y + 185); g.addColorStop(0, '#ffc983'); g.addColorStop(1, '#7a4720'); e.fillStyle = g; e.fillRect(win + 5, y + 83, ww - 10, 102); c.fillStyle = 'rgba(240,190,120,.5)'; c.fillRect(win + 5, y + 83, ww - 10, 102); }
      goods[k * 4 + i](win + 8, y + 185, ww - 16);
      const panes = [3, 1, 4, 2][(i + k) % 4]; for (let q = 1; q < panes; q++) P(win + ww * q / panes - 3, y + 78, 6, 112, col, 160, 110); if (panes > 1) P(win, y + 104, ww, 4, col, 160, 110);
      P(x, y + 20, 22, h - 20, '#d3cab6', 210, 190); P(x + w - 22, y + 20, 22, h - 20, '#d3cab6', 210, 190); } };
    band('shopA', 256, shopBand(0)); band('shopB', 256, shopBand(1)); band('shopC', 256, shopBand(2));
    const arch = (cx, y, h, w, top, ring, lit) => {
      for (const g of [c, m]) { g.fillStyle = g === c ? ring : 'rgb(205,190,0)'; g.beginPath(); g.arc(cx, y + top + w / 2, w / 2 + 14, Math.PI, 0); g.lineTo(cx + w / 2 + 14, y + h); g.lineTo(cx - w / 2 - 14, y + h); g.fill(); }
      for (const g of [c, m, e]) { g.save(); g.beginPath(); g.arc(cx, y + top + w / 2, w / 2, Math.PI, 0); g.lineTo(cx + w / 2, y + h); g.lineTo(cx - w / 2, y + h); g.closePath(); g.clip(); }
      P(cx - w / 2, y + top, w, h - top, '#20282a', 60, 120); const n = 3, pw = w / n; for (let i = 0; i < n; i++) { glass(cx - w / 2 + i * pw + 3, y + top + 4, pw - 6, w / 2 - 8, lit); glass(cx - w / 2 + i * pw + 3, y + top + w / 2 + 4, pw - 6, h - top - w / 2 - 34, lit); } P(cx - w / 2, y + h - 26, w, 26, '#3c3f3a', 110, 160);
      c.restore(); m.restore(); e.restore(); };
    band('arcade', 256, (y, h) => { stucco(y, h); eachBay(cx => arch(cx, y, h, 150, 40, '#fbf7ec', r() < 0.6)); });
    band('bank', 256, (y, h) => { for (let j = 0, q = 0; j < h; j += 32, q++) for (let x = -(q % 2) * 48; x < W; x += 96) { P(x, y + j, 96, 32, '#8f8776', 90, 210); P(x + 3, y + j + 3, 90, 26, `rgb(${214 + r() * 20 | 0},${206 + r() * 18 | 0},188)`, 190, 205); } eachBay(cx => arch(cx, y, h, 116, 52, '#e8dfca', r() < 0.4)); });
    band('dockG', 256, (y, h) => { bricks(y, h, ['#6d6259', '#7c4836', '#6f3f30', '#875140', '#64392c']); eachBay((cx, i) => { if (i % 2) { P(cx - 96, y + 54, 192, h - 54, '#3a4a46', 90, 140, 30); for (let k = 0; k < 12; k++) P(cx - 96 + k * 16, y + 54, 3, h - 54, '#2a3734', 70, 150, 30); P(cx - 108, y + 36, 216, 18, '#b8ab96', 200, 200); c.fillStyle = '#cfc5a8'; c.font = '700 54px Bahnschrift, Arial Narrow'; c.textAlign = 'center'; c.fillText(String(i * 3 + 4), cx, y + 130); } else sash(cx, y + 74, 110, 110, { sur: 0, cols: 4, rows: 3, frame: '#38423f', lit: 0.3, stone: '#b8ab96' }); }); });
    band('blank', 224, (y, h) => { bricks(y, h, ['#cdc5b8', '#d8cfc1', '#d3cabb', '#dcd3c4', '#cfc6b6']); for (let i = 0; i < 9; i++) stain(r() * W, y, 8 + r() * 20, h * (0.4 + r() * 0.5)); });
    band('stone', 96, (y, h) => { P(0, y, W, h, '#8f8878', 90, 215); for (let j = 0; j < h; j += 24) for (let x = 0; x < W;) { const w = 26 + r() * 46, t = 190 + r() * 56 | 0; P(x + 1, y + j + 1, Math.min(W - x, w) - 3, 21, `rgb(${t},${t - 7},${t - 22})`, 130 + r() * 60 | 0, 210); x += w; } });
    band('slate', 128, (y, h) => { P(0, y, W, h, '#2e383d', 90, 120); for (let j = 0, q = 0; j < h; j += 16, q++) for (let x = -(q % 2) * 12; x < W; x += 24) { const t = r() * 26; P(x + 1, y + j, 22, 14, `rgb(${74 + t | 0},${88 + t | 0},${96 + t | 0})`, 150 - (j % 32), 86 + r() * 50 | 0); } });
    band('signs', 160, (y, h) => {   // hoardings, 2.56 to 1
      const ads = [
        ['#e8dcc0', '#8c2f22', 'GANNET’S', 'SMOKED MINTS', 'Fresh. Ish.', '#2b2b28'], ['#27505a', '#f3e3b8', 'HOBB UMBRELLAS', 'IT WILL RAIN AGAIN', 'Fourteen shops, all damp', '#e9b824'],
        ['#d9a441', '#2b2320', 'MOTHER CLEAT’S', 'TAR SOAP', 'Stings because it cares', '#7a2a1c'], ['#f1ead8', '#1f4f5c', 'PORT AVERIL TRAMS', 'BACK SOON', 'Suspended since 1961', '#c8452b'], ['#7c2b26', '#f6e6c4', 'BRINE COLA', 'TASTES OF PIER', 'Now with less', '#f0c75a']];
      const w = W / 5; ads.forEach(([bg, ink, a, b, s, hi], i) => {
        const x = i * w; P(x, y, w, h, bg, 128, 130); c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip();
        c.fillStyle = hi; if (i === 0) for (let k = 0; k < 5; k++) { c.beginPath(); c.arc(x + 352 + (k % 2) * 24, y + 34 + k * 24, 13, 0, TAU); c.fill(); }
        if (i === 1) { c.beginPath(); c.arc(x + 340, y + 92, 52, Math.PI, 0); c.fill(); c.fillRect(x + 337, y + 92, 6, 46); } if (i === 2) { c.fillRect(x + 292, y + 40, 96, 62); c.fillStyle = bg; c.font = '700 26px Georgia'; c.textAlign = 'center'; c.fillText('TAR', x + 340, y + 73); }
        if (i === 3) { c.fillRect(x + 288, y + 50, 100, 52); c.fillStyle = bg; for (let k = 0; k < 4; k++) c.fillRect(x + 295 + k * 23, y + 58, 17, 20); } if (i === 4) { c.fillRect(x + 326, y + 34, 34, 96); c.fillRect(x + 335, y + 14, 16, 24); }
        c.fillStyle = ink; c.textAlign = 'left'; c.textBaseline = 'middle'; c.font = '600 23px Georgia'; c.fillText(a, x + 20, y + 32, 262); c.font = '700 41px Bahnschrift, "Arial Narrow"'; c.fillText(b, x + 20, y + 76, 266); c.font = 'italic 22px Georgia'; c.fillText(s, x + 20, y + 122, 262); c.strokeStyle = ink; c.lineWidth = 3; c.strokeRect(x + 7, y + 7, w - 14, h - 14); c.restore();
        R['ad' + i] = { u0: (x + 2) / W, u1: (x + w - 2) / W, v0: 1 - (y + h - 2) / H, v1: 1 - (y + 2) / H }; }); });
    band('road', 128, (y, h) => { const w = W / 5, list = [['GLASSHOUSE', 'City centre', '↑'], ['TALLOW DOCKS', 'Crane Gate', '↗'], ['KESTREL HTS', 'Tunnel', '↖'], ['THE CAUSEWAY', 'Bridge may be open', '↙'], ['EASTERN RISE', 'Port Averil N', '↑']];
      list.forEach(([a, b, k], i) => { const x = i * w; P(x, y, w, h, i === 3 ? '#e8b400' : '#1d4a47', 140, 90); const ink = i === 3 ? '#14171a' : '#f4efe6'; c.strokeStyle = ink; c.lineWidth = 4; c.strokeRect(x + 6, y + 6, w - 12, h - 12); c.fillStyle = ink; c.textAlign = 'left'; c.textBaseline = 'middle'; c.font = '700 42px Bahnschrift, "Arial Narrow"'; c.fillText(a, x + 22, y + 46, 290); c.font = '500 27px Bahnschrift, "Arial Narrow"'; c.fillText(b, x + 22, y + 90, 290); c.font = '700 70px Bahnschrift, Arial'; c.fillText(k, x + 326, y + 66, 70); R['road' + i] = { u0: (x + 2) / W, u1: (x + w - 2) / W, v0: 1 - (y + h - 2) / H, v1: 1 - (y + 2) / H }; }); });
    // Small swatches.
    let sx = 0; const cell = (name, w, fn, inset = 3) => { c.save(); m.save(); e.save(); for (const g of [c, m, e]) { g.beginPath(); g.rect(sx, y0, w, 128); g.clip(); } fn(sx, y0, w, 128); c.restore(); m.restore(); e.restore(); R[name] = { u0: (sx + inset) / W, u1: (sx + w - inset) / W, v0: 1 - (y0 + 128 - inset) / H, v1: 1 - (y0 + inset) / H }; sx += w; };
    const dot = (name, col, ht, ro, me, glow) => { cell(name, 48, (x, y, w, h) => P(x, y, w, h, col, ht, ro, me, glow)); const q = R[name], u = (q.u0 + q.u1) / 2, v = (q.v0 + q.v1) / 2; R[name] = { u0: u, u1: u, v0: v, v1: v }; };
    dot('plain', '#ffffff', 128, 190, 0); dot('gloss', '#ffffff', 128, 70, 0); dot('steel', '#ffffff', 128, 100, 170); dot('water', '#ffffff', 128, 12, 0); dot('lampW', '#ffe2b0', 128, 200, 0, '#ffd08a'); dot('lampR', '#ff6a4a', 128, 200, 0, '#ff3a1c'); dot('lampY', '#ffd070', 128, 200, 0, '#ffa820');
    cell('corr', 256, (x, y, w, h) => { P(x, y, w, h, '#f4f0ea', 128, 140, 20); for (let i = 0; i < 32; i++) { P(x + i * 8, y + 8, 4, h - 16, '#cfcac2', 70, 150, 20); } P(x, y, w, 7, '#dcd6cc', 200, 140); P(x, y + h - 7, w, 7, '#c4beb3', 200, 140); for (let i = 0; i < 22; i++) { c.fillStyle = `rgba(110,58,30,${0.12 + r() * 0.3})`; c.fillRect(x + r() * w, y + r() * h, 2 + r() * 7, 6 + r() * 40); } });
    cell('chev', 256, (x, y, w, h) => { P(x, y, w, h, '#ffc400', 128, 110); for (const g of [c]) { g.fillStyle = '#14171a'; for (let i = -1; i < 5; i++) { g.beginPath(); g.moveTo(x + i * 64, y + h); g.lineTo(x + i * 64 + 32, y + h); g.lineTo(x + i * 64 + 96, y + h / 2); g.lineTo(x + i * 64 + 32, y); g.lineTo(x + i * 64, y); g.lineTo(x + i * 64 + 64, y + h / 2); g.fill(); } } });
    cell('redw', 192, (x, y, w, h) => { P(x, y, w, h, '#f4efe6', 128, 120); c.fillStyle = '#cf3520'; for (let i = -2; i < 6; i++) { c.beginPath(); c.moveTo(x + i * 64, y + h); c.lineTo(x + i * 64 + 32, y + h); c.lineTo(x + i * 64 + 96, y); c.lineTo(x + i * 64 + 64, y); c.fill(); } });
    cell('awn', 128, (x, y, w, h) => { P(x, y, w, h, '#f3ecdc', 128, 220); c.fillStyle = 'rgba(90,90,90,1)'; for (let i = 0; i < 4; i++) c.fillRect(x + i * 32, y, 16, h); });
    cell('copper', 128, (x, y, w, h) => { P(x, y, w, h, '#7fae9c', 128, 150, 40); for (let i = 0; i < 40; i++) { c.fillStyle = `rgba(${r() < 0.4 ? '70,88,70' : '170,206,190'},.18)`; c.fillRect(x + r() * w, y + r() * h, 3 + r() * 10, 10 + r() * 60); } for (let i = 0; i < 8; i++) P(x + i * 16, y, 2, h, '#5d8b7b', 210, 150, 40); });
    cell('gravel', 128, (x, y, w, h) => { P(x, y, w, h, '#8b8a84', 128, 220); for (let i = 0; i < 900; i++) { c.fillStyle = grey(90 + r() * 120 | 0, 0.4); c.fillRect(x + r() * w, y + r() * h, 2, 2); } });
    cell('clock', 128, (x, y, w, h) => { P(x, y, w, h, '#d9d0bb', 128, 190); c.fillStyle = '#fbf4dd'; c.beginPath(); c.arc(x + 64, y + 64, 58, 0, TAU); c.fill(); e.fillStyle = '#c79a5a'; e.beginPath(); e.arc(x + 64, y + 64, 56, 0, TAU); e.fill(); for (const g of [c, e]) { g.strokeStyle = g === c ? '#1f2a2c' : '#1a0f05'; g.lineWidth = 5; g.beginPath(); g.arc(x + 64, y + 64, 57, 0, TAU); g.stroke(); for (let i = 0; i < 12; i++) { const a = i / 12 * TAU; g.lineWidth = i % 3 ? 3 : 6; g.beginPath(); g.moveTo(x + 64 + Math.sin(a) * 42, y + 64 - Math.cos(a) * 42); g.lineTo(x + 64 + Math.sin(a) * 52, y + 64 - Math.cos(a) * 52); g.stroke(); } g.lineWidth = 7; g.beginPath(); g.moveTo(x + 64, y + 64); g.lineTo(x + 64 - 26, y + 64 + 12); g.stroke(); g.lineWidth = 4; g.beginPath(); g.moveTo(x + 64, y + 64); g.lineTo(x + 64 + 34, y + 64 + 26); g.stroke(); } }, 0);
    cell('wood', 128, (x, y, w, h) => { P(x, y, w, h, '#b08d62', 128, 190); for (let i = 0; i < 6; i++) { P(x, y + i * 21.4, w, 2.5, '#4d3b28', 60, 220); for (let k = 0; k < 8; k++) { c.fillStyle = 'rgba(80,56,32,.2)'; c.fillRect(x + r() * w, y + i * 21.4 + r() * 20, 30 + r() * 50, 1); } } });
    cell('door', 96, (x, y, w, h) => { P(x, y, w, h, '#f2ecdf', 150, 180); P(x + 14, y + 10, w - 28, h - 10, '#ffffff', 90, 90); P(x + 22, y + 48, w - 44, 30, '#d8d8d8', 120, 90); P(x + 22, y + 84, w - 44, 34, '#d8d8d8', 120, 90); glass(x + 22, y + 16, w - 44, 26, true); });
    cell('rivet', 96, (x, y, w, h) => { P(x, y, w, h, '#e6e6e2', 128, 130, 60); P(x, y, 9, h, '#ffffff', 190, 130, 60); P(x + w - 9, y, 9, h, '#ffffff', 190, 130, 60); for (const g of [c, m]) { g.fillStyle = g === c ? 'rgba(40,48,46,.55)' : 'rgb(230,120,60)'; for (let i = 0; i < 12; i++) for (const q of [14, w - 14]) { g.beginPath(); g.arc(x + q, y + 6 + i * 10.5, 2.4, 0, TAU); g.fill(); } for (let i = 0; i < 7; i++) for (const q of [7, h - 7]) { g.beginPath(); g.arc(x + 18 + i * 10, y + q, 2.4, 0, TAU); g.fill(); } } for (let i = 0; i < 9; i++) { c.fillStyle = 'rgba(120,62,30,' + (0.12 + r() * 0.2) + ')'; c.fillRect(x + r() * w, y + r() * h * 0.6, 2 + r() * 3, 14 + r() * 40); } });
    cell('bwin', 96, (x, y, w, h) => { P(x, y, w, h, '#b9ab98', 170, 200); P(x + 9, y + 12, w - 18, h - 24, '#7d7468', 80, 220); for (let j = 0; j < 13; j++) for (let i = -1; i < 5; i++) { const t = 150 + r() * 40 | 0; c.fillStyle = `rgb(${t},${t - 18},${t - 34})`; const a = Math.max(x + 9, x + 9 + i * 16 + (j % 2) * 8), z = Math.min(x + w - 9, x + 24 + i * 16 + (j % 2) * 8); if (z > a) c.fillRect(a, y + 13 + j * 8, z - a, 7); } P(x, y + h - 12, w, 12, '#cbbda8', 210, 190); });
    cell('vent', 64, (x, y, w, h) => { P(x, y, w, h, '#8f9693', 150, 140, 80); for (let i = 0; i < 9; i++) P(x + 7, y + 9 + i * 12.5, w - 14, 6, '#2a2f2f', 60, 200); });
    y0 += 128; band('shopD', 256, shopBand(3));
    // Ghost signs: old lettering straight on the brick, four to a row.
    band('ghost', 96, (y, h) => { bricks(y, h, ['#cdc5b8', '#d8cfc1', '#d3cabb', '#dcd3c4', '#cfc6b6']); [['HOBB & SON  REMOVALS', 'no job too far, one was', '#2f4a50'], ['PIKE’S LINSEED OIL', 'for man, beast and cricket bat', '#7a2f22'], ['AVERIL STEAM LAUNDRY', 'shirts returned eventually', '#2e3a34'], ['GRUEL-O', 'the hot grey breakfast', '#8a5a1e']].forEach(([a, b, ink], i) => { const x = i * W / 4; c.globalAlpha = 0.24; c.fillStyle = ink; c.fillRect(x + 8, y + 3, W / 4 - 16, h - 6); c.globalAlpha = 0.72; c.fillStyle = '#f7f0de'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '700 45px Georgia'; c.fillText(a, x + W / 8, y + 36, W / 4 - 40); c.font = 'italic 24px Georgia'; c.fillText(b, x + W / 8, y + 74, W / 4 - 40); c.globalAlpha = 1; R['ghost' + i] = { u0: (x + 4) / W, u1: (x + W / 4 - 4) / W, v0: 1 - (y + h - 2) / H, v1: 1 - (y + 2) / H }; }); });
    // ---- second sheet: Ravelin's brick, garages, markers and race boards --------------------------------------------------
    // A window under a flat brick arch, small panes in an iron frame.
    const archWin = (cx, t, w, hh, nx, ny, ring, lit, dip = 26) => {
      for (const [g, k] of [[c, ring], [m, 'rgb(182,205,0)']]) { g.fillStyle = k; g.beginPath(); g.ellipse(cx, t + dip, w / 2 + 12, dip + 14, 0, Math.PI, 0); g.lineTo(cx + w / 2 + 12, t + dip + 8); g.lineTo(cx - w / 2 - 12, t + dip + 8); g.fill(); }
      for (const g of [c, m, e]) { g.save(); g.beginPath(); g.ellipse(cx, t + dip, w / 2, dip, 0, Math.PI, 0); g.lineTo(cx + w / 2, t + hh); g.lineTo(cx - w / 2, t + hh); g.closePath(); g.clip(); }
      P(cx - w / 2, t, w, hh, '#20282a', 74, 130); const pw = w / nx, q = hh / ny; for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) glass(cx - w / 2 + i * pw + 2, t + j * q + 2, pw - 4, q - 4, lit && r() < 0.9);
      c.fillStyle = 'rgba(8,10,10,.4)'; c.fillRect(cx - w / 2, t, w, 9); for (const g of [c, m, e]) g.restore();
    };
    const SOOT = ['#282322', '#4c2d25', '#412722', '#573329', '#382521', '#472c26', '#302321'], REDB = ['#362b28', '#663a2f', '#5c342b', '#704234', '#4f3029', '#61382e'];
    const smut = (y, h, k) => { for (let i = 0; i < 46; i++) { const x = r() * W, w = 40 + r() * 190, g = c.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, `rgba(14,13,14,${k * r()})`); g.addColorStop(1, 'rgba(14,13,14,0)'); c.fillStyle = g; c.fillRect(x, y, w, h); } };
    band('millw', 256, (y, h) => { bricks(y, h, SOOT); smut(y, h, 0.5); P(0, y + h - 12, W, 10, '#6d665b', 170, 190); eachBay(cx => { const lit = r() < 0.38; archWin(cx, y + 40, 150, 166, 6, 6, '#7a4334', lit); P(cx - 86, y + 206, 172, 11, '#857c6e', 214, 190); stain(cx - 80, y + 218, 160, 30); P(cx - BAY / 2 - 13, y, 26, h, '#4a2a23', 190, 210); }); });
    band('millG', 256, (y, h) => { bricks(y, h, SOOT); smut(y, h, 0.55); P(0, y, W, 13, '#6d665b', 180, 190); P(0, y + h - 40, W, 40, '#2a2c30', 150, 150); eachBay((cx, i) => {
      if (i % 2) return archWin(cx, y + 54, 150, 132, 6, 5, '#7a4334', r() < 0.5);
      const w = 200, x = cx - w / 2, t = y + 44, col = ['#5c2a20', '#2c463f', '#38434a', '#6a4a22'][i / 2 % 4]; for (const [g, k] of [[c, '#7f7567'], [m, 'rgb(206,190,0)']]) { g.fillStyle = k; g.beginPath(); g.ellipse(cx, t + 34, w / 2 + 16, 48, 0, Math.PI, 0); g.lineTo(cx + w / 2 + 16, y + h); g.lineTo(x - 16, y + h); g.fill(); }
      for (const g of [c, m, e]) { g.save(); g.beginPath(); g.ellipse(cx, t + 34, w / 2, 34, 0, Math.PI, 0); g.lineTo(cx + w / 2, y + h); g.lineTo(x, y + h); g.closePath(); g.clip(); }
      P(x, t, w, h, '#0f1314', 60, 200); for (let k = 0; k < 10; k++) P(x + k * 20 + 1, t + 4, 18, h, col, 140, 160); for (const s of [0, 1]) for (const q of [70, 150]) P(x + s * 102 + 4, t + q, 92, 9, '#1c2122', 170, 120, 60);
      c.fillStyle = 'rgba(238,228,206,.82)'; c.font = '700 60px Bahnschrift, "Arial Narrow"'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(String(i / 2 + 3), cx - 50, t + 116); for (const g of [c, m, e]) g.restore();
      P(cx - 9, y + 16, 18, 14, '#f6d9a0', 200, 120, 0, '#ffc87a'); }); });
    band('terr', 224, (y, h) => { bricks(y, h, REDB); smut(y, h, 0.4); eachBay(cx => { sash(cx, y + 52, 74, 126, { sur: 0, stone: '#b5aa97', lit: 0.4 }); P(cx - 50, y + 26, 100, 24, '#b5aa97', 196, 190); }); P(0, y, W, 9, '#8d8374', 190, 190); });
    // Four fronts, each 6.4 m wide: a door with a fanlight, and a parlour window.
    band('terrG', 256, (y, h) => { bricks(y, h, REDB); smut(y, h, 0.4); P(0, y + h - 26, W, 26, '#3a3a3c', 160, 170); for (let i = 0; i < 4; i++) { const x = i * BAY * 2 + 112, col = ['#27463f', '#7a2a20', '#22364a', '#b08a34'][i]; P(x - 58, y + 30, 116, h - 30, '#b5aa97', 200, 185); P(x - 44, y + 46, 88, h - 46, '#15191a', 80, 160); glass(x - 40, y + 50, 80, 34, r() < 0.8); P(x - 40, y + 90, 80, h - 96, col, 130, 80); for (const [a, b, k] of [[-30, 100, 40], [4, 100, 40], [-30, 156, 62], [4, 156, 62]]) P(x + a, y + b, 26, k, col, 96, 90); P(x + 24, y + 150, 7, 7, '#d9b65c', 220, 60, 200); P(x - 56, y + h - 14, 112, 14, '#c9beaa', 220, 190);
      const wx = i * BAY * 2 + 352; P(wx - 86, y + 50, 172, 24, '#b5aa97', 200, 190); sash(wx, y + 76, 138, 118, { sur: 0, stone: '#b5aa97', cols: 3, lit: 0.62 }); } });
    // Garage fronts, again 6.4 m each: a car on the lift, a shut roller door, a paint bay, the office.
    band('workG', 256, (y, h) => { P(0, y, W, h, '#c9bfae', 128, 190); for (let i = 0; i < 160; i++) { c.fillStyle = `rgba(70,62,52,${r() * 0.12})`; c.fillRect(r() * W, y + r() * h, 20 + r() * 90, 6 + r() * 30); }
      ['AVERIL MOTOR WORKS', 'TYRES  &  SPRINGS', 'PAINT  &  PANELS', 'OPEN LATE'].forEach((name, i) => { const x = i * BAY * 2; P(x, y + 6, BAY * 2, 50, '#14171a', 170, 90); c.fillStyle = '#ffc400'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '700 36px Bahnschrift, "Arial Narrow"'; c.fillText(name, x + BAY, y + 32, 450); e.fillStyle = 'rgba(255,170,40,.5)'; e.textAlign = 'center'; e.textBaseline = 'middle'; e.font = c.font; e.fillText(name, x + BAY, y + 32, 450); P(x, y + 56, BAY * 2, 7, '#ffc400', 190, 110);
        const X = x + 40, w = 432, t = y + 76, hh = h - 76; P(X - 12, t - 10, w + 24, hh + 10, '#7d776b', 200, 190);
        if (i === 1) { P(X, t, w, hh, '#8f9a9b', 128, 130, 60); for (let k = 0; k < 15; k++) P(X, t + k * 12, w, 4, '#69757a', 70, 130, 60); c.fillStyle = '#c8321f'; c.font = '700 120px Bahnschrift, "Arial Narrow"'; c.fillText('2', x + BAY, t + hh / 2 + 6); return; }
        const g = c.createLinearGradient(0, t, 0, t + hh), l = e.createLinearGradient(0, t, 0, t + hh); g.addColorStop(0, '#fbe3b4'); g.addColorStop(1, '#a8793f'); l.addColorStop(0, '#ffd798'); l.addColorStop(1, '#8a5424'); c.fillStyle = g; e.fillStyle = l; c.fillRect(X, t, w, hh); e.fillRect(X, t, w, hh); m.fillStyle = 'rgb(70,120,0)'; m.fillRect(X, t, w, hh);
        const dark = 'rgba(28,24,20,.92)'; both(dark, q => { q.fillRect(X, t + hh - 14, w, 14); for (let k = 1; k < 6; k++) q.fillRect(X + k * w / 6 - 2, t, 4, 16); });
        if (i === 3) { for (let k = 0; k < 7; k++) both(dark, q => q.fillRect(X + k * 72 - 3, t, 7, hh)); both(dark, q => q.fillRect(X, t + 62, w, 6)); both(dark, q => q.fillRect(X + 150, t + 110, 130, hh)); return; }
        // A car in the air on two posts, or masked up in the paint bay.
        const cy = i ? t + hh - 44 : t + 62, cx = X + w / 2; if (!i) both(dark, q => { q.fillRect(cx - 140, t + 8, 14, hh); q.fillRect(cx + 126, t + 8, 14, hh); q.fillRect(cx - 130, cy + 20, 260, 8); }); both(i ? '#8c3a28' : '#2b4650', q => { q.moveTo(cx - 118, cy + 14); q.lineTo(cx - 116, cy - 6); q.lineTo(cx - 60, cy - 14); q.lineTo(cx - 28, cy - 38); q.lineTo(cx + 40, cy - 38); q.lineTo(cx + 74, cy - 12); q.lineTo(cx + 118, cy - 4); q.lineTo(cx + 118, cy + 14); q.fill(); }); ball(cx - 68, cy + 16, 19, 19, '#16181a'); ball(cx + 70, cy + 16, 19, 19, '#16181a');
        row(5, X + 8, 100, (q, k) => box(q - 7, t + 30 + (k % 3) * 9, 14, 40, k % 2 ? '#7a3a22' : '#3a4a4c')); }); });
    const region = (name, x, y, w, h, inset = 2) => { R[name] = { u0: (x + inset) / W, u1: (x + w - inset) / W, v0: 1 - (y + h - inset) / H, v1: 1 - (y + inset) / H }; };
    band('road2', 128, (y, h) => { const w = W / 5; [['RAVELIN', 'Mill streets', '↑'], ['HALDEN BRIDGE', 'Ravelin', '↗'], ['RAVELIN PASS', 'City and Westway', '↑'], ['THE RAMPARTS', 'Ring road', '↻'], ['THE STRAND', 'Glasshouse', '↑']].forEach(([a, b, k], i) => { const x = i * w; P(x, y, w, h, '#1d4a47', 140, 90); c.strokeStyle = c.fillStyle = '#f4efe6'; c.lineWidth = 4; c.strokeRect(x + 6, y + 6, w - 12, h - 12); c.textAlign = 'left'; c.textBaseline = 'middle'; c.font = '700 42px Bahnschrift, "Arial Narrow"'; c.fillText(a, x + 22, y + 46, 290); c.font = '500 27px Bahnschrift, "Arial Narrow"'; c.fillText(b, x + 22, y + 90, 290); c.font = '700 70px Bahnschrift, Arial'; c.textAlign = 'center'; c.fillText(k, x + 360, y + 66, 70); region('sign' + i, x, y, w, h); }); });
    // Banners of the evening's racing.
    band('event', 160, (y, h) => { const w = W / 5; [['#14171a', '#ffc400', 'DUSK TRIALS', 'PORT AVERIL'], ['#c9371f', '#f4efe6', 'LAMPLIGHT CUP', 'CLOSED ROADS TONIGHT'], ['#f4efe6', '#14171a', 'AVERIL MOTOR CLUB', 'FOUNDED IN A CAR PARK'], ['#27505a', '#f3e3b8', 'HOBB UMBRELLAS', 'OFFICIAL RAIN PARTNER'], ['#ffc400', '#14171a', 'BRINE COLA', 'DRINK IT STANDING UP']].forEach(([bg, ink, a, b], i) => { const x = i * w; P(x, y, w, h, bg, 128, 150); c.fillStyle = ink; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '700 58px Bahnschrift, "Arial Narrow"'; c.fillText(a, x + w / 2, y + 66, w - 40); c.font = '600 27px Bahnschrift, "Arial Narrow"'; c.fillText(b, x + w / 2, y + 118, w - 40); c.fillRect(x + 20, y + 14, w - 40, 5); c.fillRect(x + 20, y + h - 19, w - 40, 5); region('banner' + i, x, y, w, h); }); });
    // Marker signs: a tall blade, a square painted on the ground and a word under it, for each kind. They share their marks with the map in the interface.
    band('marker', 512, (y, h) => {
      const KIND = { circuit: ['#ffc400', '#14171a', 'CIRCUIT'], garage: ['#f4efe6', '#14171a', 'GARAGE'], event: ['#d8321f', '#f4efe6', 'TIMED'] };
      const mark = { circuit: (g, x, q, s) => { g.lineWidth = s * 0.17; g.lineJoin = 'round'; g.beginPath(); g.moveTo(x - s * 0.36, q + s * 0.34); g.lineTo(x - s * 0.36, q - s * 0.22); g.quadraticCurveTo(x - s * 0.34, q - s * 0.4, x - s * 0.1, q - s * 0.34); g.lineTo(x + s * 0.02, q - s * 0.04); g.lineTo(x + s * 0.34, q - s * 0.1); g.quadraticCurveTo(x + s * 0.42, q + s * 0.3, x + s * 0.2, q + s * 0.34); g.closePath(); g.stroke(); },
        garage: (g, x, q, s) => { g.save(); g.translate(x, q); g.rotate(Math.PI / 4); g.fillRect(-s * 0.09, -s * 0.3, s * 0.18, s * 0.62); g.lineWidth = s * 0.15; for (const k of [-1, 1]) { g.beginPath(); g.arc(0, k * s * 0.38, s * 0.17, k < 0 ? -0.9 : 2.25, k < 0 ? 4.05 : 7.2); g.stroke(); } g.restore(); },
        event: (g, x, q, s) => { g.lineWidth = s * 0.11; g.beginPath(); g.arc(x, q + s * 0.06, s * 0.33, 0, TAU); g.stroke(); g.fillRect(x - s * 0.1, q - s * 0.46, s * 0.2, s * 0.11); g.fillRect(x - s * 0.045, q - s * 0.36, s * 0.09, s * 0.1); g.beginPath(); g.moveTo(x, q + s * 0.06); g.lineTo(x + s * 0.16, q - s * 0.12); g.stroke(); } };
      Object.entries(KIND).forEach(([kind, [bg, ink, word]], i) => {
        const x = i * 128; P(x, y, 128, h, '#14171a', 128, 90, 0, '#0c0b08'); P(x + 7, y + 7, 114, h - 14, bg, 140, 80); e.fillStyle = bg; e.globalAlpha = 0.22; e.fillRect(x + 7, y + 7, 114, h - 14); e.globalAlpha = 1; for (const g of [c, e]) { g.fillStyle = g.strokeStyle = g === c ? ink : ink === '#14171a' ? '#000' : '#a89c88'; mark[kind](g, x + 64, y + 72, 92); g.save(); g.translate(x + 66, y + 300); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '700 92px Bahnschrift, "Arial Narrow"'; g.fillText(word, 0, 0, 290); g.restore(); } region('blade-' + kind, x, y, 128, h, 1);
        if (kind === 'circuit') for (let a = 0; a < 6; a++) for (let b = 0; b < 2; b++) if ((a + b) % 2) for (const g of [c, e]) { g.fillStyle = g === c ? ink : '#000'; g.fillRect(x + 7 + a * 19, y + h - 45 + b * 19, 19, 19); }
        const X = 384 + i * 256; P(X, y, 256, 256, bg, 128, 150); c.fillStyle = c.strokeStyle = ink; c.lineWidth = 9; c.strokeRect(X + 13, y + 13, 230, 230); mark[kind](c, X + 128, y + 130, 178); region('pad-' + kind, X, y, 256, 256); P(X, y + 256, 256, 96, bg, 128, 150); c.fillStyle = ink; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '700 74px Bahnschrift, "Arial Narrow"'; c.fillText(word, X + 128, y + 308, 230); region('word-' + kind, X, y + 256, 256, 96);
      });
      const chev = (name, x, q, w, hh, bg, ink, n) => { P(x, q, w, hh, bg, 128, 100); e.fillStyle = bg; e.globalAlpha = 0.22; e.fillRect(x, q, w, hh); e.globalAlpha = 1; const s = w / n; for (const g of [c, e]) { g.fillStyle = g === c ? ink : '#000'; for (let k = 0; k < n; k++) { const a = x + k * s; g.beginPath(); g.moveTo(a, q); g.lineTo(a + s * 0.45, q); g.lineTo(a + s * 0.95, q + hh / 2); g.lineTo(a + s * 0.45, q + hh); g.lineTo(a, q + hh); g.lineTo(a + s * 0.5, q + hh / 2); g.fill(); } } region(name, x, q, w, hh); };
      P(1152, y, 512, 128, '#d8321f', 128, 100); e.fillStyle = 'rgba(216,50,31,.22)'; e.fillRect(1152, y, 512, 128); c.fillStyle = '#f4efe6';   // points up: closed, and no hint of a way to turn
      for (let k = 0; k < 6; k++) { const a = 1152 + k * 512 / 6, s = 512 / 6; c.beginPath(); [[0, 0.98], [0.5, 0.46], [1, 0.98], [1, 0.54], [0.5, 0.02], [0, 0.54]].forEach(([u, w], i) => c[i ? 'lineTo' : 'moveTo'](a + u * s, y + w * 128)); c.fill(); } region('shutR', 1152, y, 512, 128);
       chev('arrow', 1152, y + 128, 512, 160, '#14171a', '#ffc400', 3);
      P(1664, y, 384, 128, '#f4efe6', 128, 130); for (let a = 0; a < 12; a++) for (let b = 0; b < 4; b++) if ((a + b) % 2) { c.fillStyle = '#14171a'; c.fillRect(1664 + a * 32, y + b * 32, 32, 32); } region('cheq', 1664, y, 384, 128);
      P(384, y + 352, 1152, 160, '#14171a', 128, 110); e.fillStyle = 'rgba(255,190,60,.45)'; e.font = c.font = '700 104px Bahnschrift, "Arial Narrow"'; c.fillStyle = '#ffc400'; for (const g of [c, e]) { g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('PORT AVERIL  DUSK TRIALS', 960, y + 436, 900); } for (const s of [384, 1440]) for (let a = 0; a < 3; a++) for (let b = 0; b < 5; b++) if ((a + b) % 2) { c.fillStyle = '#f4efe6'; c.fillRect(s + a * 32, y + 352 + b * 32, 32, 32); } region('startB', 384, y + 352, 1152, 160);
    });
    // Grain and rain streaks over everything, so no wall is one flat colour.
    const n = canvas(256, 256), g = n.getContext('2d'), id = g.createImageData(256, 256); for (let i = 0; i < 65536; i++) { const v = 205 + r() * 50; id.data[i * 4] = v; id.data[i * 4 + 1] = v; id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; } g.putImageData(id, 0, 0);
    c.globalCompositeOperation = 'multiply'; c.fillStyle = c.createPattern(n, 'repeat'); c.fillRect(0, 0, W, H);
    const tex = (cv, srgb) => { const t = new THREE.CanvasTexture(cv); t.wrapS = THREE.RepeatWrapping; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
    return { map: tex(cc, true), orm: tex(cm), glow: tex(ce, true) };
  }

  // Ground surfaces as layers of one array texture: red and green are the surface slope, blue brightness, alpha height.
  const LAYER = { asphalt: 0, slabs: 1, setts: 2, grass: 3, waves: 4, noise: 5 };
  function paintTiles() {
    const N = 256, data = new Uint8Array(N * N * 4 * 6), r = seeded(5), H = new Float32Array(N * N), A = new Float32Array(N * N);
    // Tiling value noise.
    const lattice = (n) => { const g = new Float32Array(n * n); for (let i = 0; i < n * n; i++) g[i] = r(); return (x, y) => { const X = x / N * n, Y = y / N * n, i = X | 0, j = Y | 0, u = X - i, v = Y - j, s = u * u * (3 - 2 * u), t = v * v * (3 - 2 * v), a = g[i % n + j % n * n], b = g[(i + 1) % n + j % n * n], c = g[i % n + (j + 1) % n * n], d = g[(i + 1) % n + (j + 1) % n * n]; return lerp(lerp(a, b, s), lerp(c, d, s), t); }; };
    const n4 = lattice(4), n9 = lattice(9), n20 = lattice(20), n47 = lattice(47), n110 = lattice(110), fbm = (x, y) => n4(x, y) * 0.42 + n9(x, y) * 0.28 + n20(x, y) * 0.17 + n47(x, y) * 0.09 + n110(x, y) * 0.04;
    const layer = (k, bump, fn) => {
      for (let y = 0, i = 0; y < N; y++) for (let x = 0; x < N; x++, i++) { const [h, b] = fn(x, y); H[i] = h; A[i] = b; }
      for (let y = 0, i = 0, o = k * N * N * 4; y < N; y++) for (let x = 0; x < N; x++, i++, o += 4) { const dx = H[(x + 1) % N + y * N] - H[(x + N - 1) % N + y * N], dy = H[x + (y + 1) % N * N] - H[x + (y + N - 1) % N * N]; data[o] = clamp(128 - dx * bump, 0, 255); data[o + 1] = clamp(128 - dy * bump, 0, 255); data[o + 2] = clamp(A[i] * 255, 0, 255); data[o + 3] = clamp(H[i] * 255, 0, 255); }
    };
    layer(LAYER.asphalt, 150, (x, y) => { const g = r(); return [n47(x, y) * 0.35 + n110(x, y) * 0.3 + g * 0.35, 0.36 + g * 0.3 + n9(x, y) * 0.2]; });
    layer(LAYER.slabs, 260, (x, y) => { const row = y / 64 | 0, X = (x + (row % 2) * 43) % N, col = X / 85.34 | 0, ex = Math.min(X % 85.34, 85.34 - X % 85.34), ey = Math.min(y % 64, 64 - y % 64), j = Math.min(ex, ey) < 1.6 ? 0 : 1, t = ((row * 7 + col * 5) % 6) / 6; return [j * 0.7 + n47(x, y) * 0.14, j ? 0.56 + t * 0.14 + n20(x, y) * 0.14 : 0.3]; });
    layer(LAYER.setts, 230, (x, y) => { const row = y / 32 | 0, X = (x + (row % 2) * 21) % N, w = 42.67, col = X / w | 0, ex = Math.min(X % w, w - X % w), ey = Math.min(y % 32, 32 - y % 32), e = smooth(0, 9, Math.min(ex, ey)); return [e * 0.8 + n110(x, y) * 0.1, 0.26 + e * 0.26 + ((row * 5 + col * 11) % 7) / 7 * 0.16 + n20(x, y) * 0.08]; });
    layer(LAYER.grass, 170, (x, y) => { const g = r(), f = fbm(x, y); return [n110(x, y) * 0.5 + g * 0.4, 0.3 + f * 0.4 + g * 0.2]; });
    layer(LAYER.waves, 330, (x, y) => { const X = x / N * TAU, Y = y / N * TAU, f = fbm(x, y); return [0.5 + 0.09 * Math.sin(X * 3 + Y * 2 + f * 5) + 0.07 * Math.sin(X * 7 - Y * 4 + f * 7) + 0.05 * Math.sin(Y * 11 + X * 5 + f * 4) + (f - 0.5) * 0.3, f]; });
    layer(LAYER.noise, 200, (x, y) => { const f = fbm(x, y); return [f, f]; });
    const t = new THREE.DataArrayTexture(data, N, N, 6); t.format = THREE.RGBAFormat; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t;
  }

  // Leaf clumps on cards. Regions in LEAF are top-down, as the texture is not flipped.
  const LEAF = {};
  function paintLeaves() {
    const W = 1024, H = 512, cv = canvas(W, H), c = cv.getContext('2d', { willReadFrequently: true }), r = seeded(31), cell = (name, x, y, w, h, fn) => { fn(x, y, w, h); LEAF[name] = { u0: x / W, u1: (x + w) / W, v0: (y + h) / H, v1: y / H }; };
    const leaf = (x, y, s, l) => { c.fillStyle = `hsl(${74 + r() * 26},${26 + r() * 16}%,${l + r() * 8}%)`; c.beginPath(); c.ellipse(x, y, s, s * 0.55, r() * Math.PI, 0, TAU); c.fill(); };
    const blob = (n, sz, inside) => (x, y, w, h) => { for (let i = 0; i < n; i++) { const a = r() * TAU, q = Math.sqrt(r()), px = Math.cos(a) * q, py = Math.sin(a) * q; if (inside && !inside(px, py)) continue; const k = i / n; leaf(x + w / 2 + px * (w / 2 - sz), y + h / 2 + py * (h / 2 - sz), sz * (0.7 + r() * 0.6), 14 + k * 20 - py * 6); } };
    const lumpy = (a, b) => { const an = Math.atan2(b, a), q = Math.hypot(a, b); return q < 0.72 + 0.2 * Math.sin(an * 5 + 1) + 0.12 * Math.sin(an * 9); };
    cell('broad', 0, 0, 320, 320, blob(1500, 11, lumpy)); cell('pine', 320, 0, 384, 160, blob(1300, 8, lumpy)); cell('hedge', 0, 330, 512, 180, (x, y, w, h) => { for (let i = 0; i < 2600; i++) leaf(x + r() * w, y + 26 + r() * (h - 26) + Math.sin(i) * 9, 9, 14 + i / 2600 * 18); });
    cell('poplar', 720, 0, 150, 512, blob(1700, 9, (a, b) => Math.abs(a) < (b > 0 ? 0.92 : 0.92 * Math.sqrt(1 - b * b)) * (0.86 + 0.14 * Math.sin(b * 22 + a * 3))));
    cell('scrub', 330, 170, 370, 150, (x, y, w, h) => { for (let i = 0; i < 900; i++) { const px = r(), t = Math.sin(px * Math.PI) * (0.5 + 0.5 * Math.sin(px * 17)) * 0.6 + 0.3; leaf(x + px * w, y + h - 6 - r() * h * t, 8, 16 + r() * 16); } });
    const id = c.getImageData(0, 0, W, H), d = id.data; for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 200) { d[i] = 58; d[i + 1] = 70; d[i + 2] = 40; }
    const t = new THREE.DataTexture(new Uint8Array(d.buffer), W, H, THREE.RGBAFormat); t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true; return t;
  }

  // Tyre-dark lanes, seams and patches: one lane wide, 24 m long, laid over the asphalt.
  function paintWear() {
    const cv = canvas(256, 1024), c = cv.getContext('2d'), r = seeded(9);
    for (const x of [74, 182]) { const g = c.createLinearGradient(x - 34, 0, x + 34, 0); g.addColorStop(0, 'rgba(12,13,14,0)'); g.addColorStop(0.5, 'rgba(12,13,14,.34)'); g.addColorStop(1, 'rgba(12,13,14,0)'); c.fillStyle = g; c.fillRect(x - 34, 0, 68, 1024); }
    { const g = c.createLinearGradient(88, 0, 168, 0); g.addColorStop(0, 'rgba(10,11,12,0)'); g.addColorStop(0.5, 'rgba(10,11,12,.22)'); g.addColorStop(1, 'rgba(10,11,12,0)'); c.fillStyle = g; c.fillRect(88, 0, 80, 1024); }
    c.fillStyle = 'rgba(16,17,18,.36)'; c.fillRect(150, 300, 92, 210); c.fillStyle = 'rgba(120,120,116,.14)'; c.fillRect(14, 700, 100, 150);
    c.strokeStyle = 'rgba(6,7,8,.42)'; c.lineWidth = 1.6; for (let i = 0; i < 6; i++) { let x = r() * 256, y = r() * 1024; c.beginPath(); c.moveTo(x, y); for (let k = 0; k < 9; k++) { x += (r() - 0.5) * 30; y += 14 + r() * 22; c.lineTo(x, y); } c.stroke(); }
    c.fillStyle = 'rgba(6,7,8,.6)'; c.fillRect(0, 0, 2, 1024);
    const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  }

  // ---- what lies where -------------------------------------------------------------------------------------------------
  const CLS = { highway: 1, avenue: 2, hill: 3, causeway: 4, alley: 5 };
  const TOWN = new Set(); let road, cls, townG, top;      // on the 2 m wall grid: distance to asphalt, nearest road's class, town flag, height of whatever stands there
  const cellAt = (x, z) => clamp(Math.round((x - B.x0) / WS), 0, WX - 1) + clamp(Math.round((z - B.z0) / WS), 0, WZ - 1) * WX;
  const wallAt = (x, z) => World.grid(World.outline, WS, WX, WZ, x, z), roadAt = (x, z) => World.grid(road, WS, WX, WZ, x, z), g0 = World.ground;
  const lotAt = (x, z, m = 0) => MAP.lots.find(l => Math.abs(x - l.x) < l.w / 2 + m && Math.abs(z - l.z) < l.d / 2 + m);
  const spots = [];                                       // ground kept free for landmarks: { x, z, r }
  const kept = (x, z, m = 0) => spots.some(s => Math.hypot(x - s.x, z - s.z) < s.r + m);
  const inTown = (x, z) => (x > -650 && x < 660 && z > -360 && z < 700) || inRavelin(x, z);

  function survey() {
    const isGrid = id => /^[ABCD]/.test(id), isMill = id => /^[TUV]/.test(id);
    for (const e of World.edges) if ((isGrid(e.a) && isGrid(e.b)) || e.cls === 'alley' || (isGrid(e.b) && /^S[1-5]$/.test(e.a)) || (e.name === 'The Strand' && /^S[1-4]$/.test(e.a)) || isMill(e.a) || isMill(e.b)) TOWN.add(e.id);
    const n = WX * WZ, best = new Float32Array(n).fill(1e6); road = new Float32Array(n).fill(30); cls = new Uint8Array(n); townG = new Uint8Array(n); top = new Float32Array(n);
    // Same recipe as the walls in world.js, without the verge, so kerbs stay parallel to walls round every corner.
    const tmp = new Float32Array(n).fill(1e6), hit = new Int32Array(n), smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
    for (const e of World.edges) {
      let hits = 0; const R0 = e.half, m = R0 + 22;
      for (let i = 0; i < e.n - 1; i++) {
        const ax = e.x[i], az = e.z[i], bx = e.x[i + 1] - ax, bz = e.z[i + 1] - az, l2 = bx * bx + bz * bz;
        const i0 = Math.max(0, Math.ceil((Math.min(ax, ax + bx) - m - B.x0) / WS)), i1 = Math.min(WX - 1, (Math.max(ax, ax + bx) + m - B.x0) / WS | 0), j0 = Math.max(0, Math.ceil((Math.min(az, az + bz) - m - B.z0) / WS)), j1 = Math.min(WZ - 1, (Math.max(az, az + bz) + m - B.z0) / WS | 0);
        for (let j = j0; j <= j1; j++) for (let q = i0; q <= i1; q++) { const x = B.x0 + q * WS - ax, z = B.z0 + j * WS - az, t = clamp((x * bx + z * bz) / l2, 0, 1), dx = x - bx * t, dz = z - bz * t, d = Math.sqrt(dx * dx + dz * dz) - R0, c = q + j * WX; if (tmp[c] === 1e6) hit[hits++] = c; if (d < tmp[c]) tmp[c] = d; }
      }
      for (let k = 0; k < hits; k++) { const c = hit[k], d = tmp[c]; road[c] = smin(road[c], d, e.cls === 'alley' ? 5 : 11); if (d < best[c] - (e.cls === 'alley' ? 1 : 0)) { best[c] = d; cls[c] = CLS[e.cls]; townG[c] = TOWN.has(e.id) ? 1 : 0; } tmp[c] = 1e6; }
    }
    const { height: h, HX } = World;
    for (let j = 0, c = 0; j < WZ; j++) for (let i = 0; i < WX; i++, c++) { const a = (i >> 1) + (j >> 1) * HX, b = i & 1 ? 1 : 0, d = j & 1 ? HX : 0; top[c] = opened(B.x0 + i * WS, B.z0 + j * WS) ? World.SEA : (h[a] + h[a + b] + h[a + d] + h[a + b + d]) / 4; }
    deckTop();
  }
  // The drawbridge leaves hang over open water, though the wheels think there is land beneath them. From CUT metres up a leaf on, no ground is drawn.
  const CUT = 6, leaves = World.ramps.filter(r => r.kind === 'bridge');
  const opened = (x, z) => { for (const r of leaves) { const dx = x - r.x, dz = z - r.z, a = dx * r.dx + dz * r.dz + r.len / 2; if (a > CUT && a < r.len + 20 && Math.abs(dx * r.dz - dz * r.dx) < 34) return true; } return overWater(x, z); };
  // Marks a building's outline in the height field.
  function stand(poly, y) {
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const [x, z] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    for (let j = Math.max(0, Math.ceil((z0 - B.z0) / WS)); j <= Math.min(WZ - 1, (z1 - B.z0) / WS); j++) for (let i = Math.max(0, Math.ceil((x0 - B.x0) / WS)); i <= Math.min(WX - 1, (x1 - B.x0) / WS); i++) {
      const x = B.x0 + i * WS, z = B.z0 + j * WS; let s = false; for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) { const p = poly[a], q = poly[b]; if ((p[1] > z) !== (q[1] > z) && x < (q[0] - p[0]) * (z - p[1]) / (q[1] - p[1]) + p[0]) s = !s; }
      if (s) { const c = i + j * WX; if (y > top[c]) top[c] = y; }
    }
  }
  const disc = (x, z, r, y) => { const p = []; for (let i = 0; i < 10; i++) p.push([x + Math.sin(i / 10 * TAU) * r, z + Math.cos(i / 10 * TAU) * r]); stand(p, y); };

  // ---- ground ------------------------------------------------------------------------------------------------------------
  function buildGround(mat) {
    const { HX, HZ, HS, height: H } = World, colour = new Uint8Array(HX * HZ * 4), low = new Float32Array(HX * HZ);
    const sand = C('#8d7f64'), wet = C('#7d786a'), rock = C('#8d8778'), grassA = C('#56602f'), grassB = C('#7d7743'), yard = C('#6d675c'), slab = C('#a79f90'), shoulder = C('#5a5e5e'), chalk = C('#8b8474'), dock = C('#8b9090'), sett = C('#8f877a'), n2 = (x, z) => Math.sin(x * 0.031 + Math.sin(z * 0.023) * 2) * Math.cos(z * 0.027 - x * 0.011) * 0.5 + 0.5;
    for (let j = 0, c = 0; j < HZ; j++) for (let i = 0; i < HX; i++, c++) {
      const x = B.x0 + i * HS, z = B.z0 + j * HS, w = i * 2 + j * 2 * WX, d = World.outline[w], y = H[c], lot = d < 1 && lotAt(x, z); let k, mix = 0;    // mix: 0 bare, 1 paved, 2 grass
      if (lot) k = lot.kind === 'docks' ? dock : sett;
      else if (d < 1.8) { const q = cls[w]; k = q === 1 ? shoulder : q === 3 || q === 4 ? chalk : slab; mix = q === 2 || q === 5 ? 1 : 0; }
      else if (y < 0.7) k = wet; else if (World.isSea(x, z) && y < 7) k = y < 1.6 ? sand : rock;
      else if (inTown(x, z) && townG[w] && (x < 1500 || d < 15)) k = yard;
      else { const gx = H[Math.min(c + 1, H.length - 1)] - y, gz = H[Math.min(c + HX, H.length - 1)] - y; if (gx * gx + gz * gz > 9) k = rock; else { k = n2(x, z) > 0.5 ? grassB : grassA; mix = 2; } }
      const f = 0.86 + 0.28 * n2(z * 1.7, x * 1.3); for (let q = 0; q < 3; q++) colour[c * 4 + q] = clamp(k[q] * f, 0, 255); colour[c * 4 + 3] = mix * 127; low[c] = y;
    }
    const tun = World.edges.find(e => e.tunnel), bored = (x, z) => { if (Math.abs(x - 420) > 260 || Math.abs(z + 785) > 90) return false; const q = World.nearest(x, z, e => e === tun); return !!q && Math.abs(q.lat) < 12.5 && q.s > TUN[0] + 3 && q.s < tun.len - TUN[1] - 3; };   // the tunnel lays its own road
    const gap = opened, K = CS / HS, BL = 4, nb = Math.ceil(HX / BL), coarse = new Uint8Array(nb * (Math.ceil(HZ / BL) + 1));
    for (let j = 0; j < HZ - 1; j += BL) for (let i = 0; i < HX - 1; i += BL) { let m = 99; for (let q = j; q <= Math.min(j + BL, HZ - 1); q++) for (let p = i; p <= Math.min(i + BL, HX - 1); p++) m = Math.min(m, World.outline[p * 2 + q * 2 * WX]); coarse[i / BL + j / BL * nb] = m > 20 && i + BL < HX && j + BL < HZ ? 1 : 0; }
    const even = (i, j) => {
      const c = i + j * HX, a = H[c], b = H[c + BL], d = H[c + BL * HX], e = H[c + BL * HX + BL], m = (c + 2 + 2 * HX) * 4;
      for (let q = 0; q <= BL; q++) for (let p = 0; p <= BL; p++) { const v = c + p + q * HX, x = p / BL, z = q / BL; if (Math.abs(H[v] - lerp(lerp(a, b, x), lerp(d, e, x), z)) > 0.025 || colour[v * 4 + 3] !== colour[m + 3] || Math.abs(colour[v * 4] - colour[m]) > 34) return false; }
      for (let q = 0; q < BL; q++) for (let p = 0; p < BL; p++) { const x = B.x0 + (i + p + 0.5) * HS, z = B.z0 + (j + q + 0.5) * HS; if (gap(x, z) || bored(x, z)) return false; }
      return true;
    };
    for (let cz = 0; cz < NZ; cz++) for (let cx = 0; cx < NX; cx++) {
      const P = [], K4 = [], N = [], I = [], id = new Map(), i0 = cx * K, j0 = cz * K;
      const vert = (i, j) => { const c = i + j * HX; let v = id.get(c); if (v === undefined) {
        v = P.length / 3; id.set(c, v); P.push(B.x0 + i * HS, low[c], B.z0 + j * HS); const l = H[c - (i > 0 ? 1 : 0)], r = H[c + (i < HX - 1 ? 1 : 0)], u = H[c - (j > 0 ? HX : 0)], d = H[c + (j < HZ - 1 ? HX : 0)], nx = l - r, nz = u - d, q = Math.hypot(nx, 2 * HS, nz); N.push(nx / q * 127, 2 * HS / q * 127, nz / q * 127, 0); for (let k = 0; k < 4; k++) K4.push(colour[c * 4 + k]); } return v; };
      for (let j = j0; j < Math.min(j0 + K, HZ - 1); j += BL) for (let i = i0; i < Math.min(i0 + K, HX - 1); i += BL) {
        const iE = Math.min(i + BL, HX - 1), jE = Math.min(j + BL, HZ - 1); let near = 99, hi = -99;
        for (let q = j; q <= jE; q++) for (let p = i; p <= iE; p++) { near = Math.min(near, World.outline[p * 2 + q * 2 * WX]); hi = Math.max(hi, H[p + q * HX]); }
        if (hi < -2.5) continue;   // sea bed
        if (iE - i === BL && jE - j === BL && (near > 7 ? !opened(B.x0 + (i + 2) * HS, B.z0 + (j + 2) * HS) && !opened(B.x0 + i * HS, B.z0 + j * HS) && !opened(B.x0 + iE * HS, B.z0 + jE * HS) && !opened(B.x0 + iE * HS, B.z0 + j * HS) && !opened(B.x0 + i * HS, B.z0 + jE * HS) : even(i, j))) {
          // Off the road, or where the ground is plane to 2 cm: a fan over the block. It keeps the points along an edge unless both sides of that edge are far from any road, so nothing cracks.
          const bi = i / BL, bj = j / BL, far = (p, q) => coarse[bi + bj * nb] && p >= 0 && q >= 0 && p < nb && coarse[p + q * nb], m = vert(i + 2, j + 2), rim = [], side = (skip, f) => { for (let k = 0; k < 4; k += skip ? 4 : 1) rim.push(f(k)); };
          side(far(bi - 1, bj), k => vert(i, j + k)); side(far(bi, bj + 1), k => vert(i + k, j + 4)); side(far(bi + 1, bj), k => vert(i + 4, j + 4 - k)); side(far(bi, bj - 1), k => vert(i + 4 - k, j));
          for (let k = 0; k < rim.length; k++) I.push(m, rim[k], rim[(k + 1) % rim.length]); continue;
        }
        for (let q = j; q < jE; q++) for (let p = i; p < iE; p++) { if (gap(B.x0 + (p + 0.5) * HS, B.z0 + (q + 0.5) * HS) || bored(B.x0 + (p + 0.5) * HS, B.z0 + (q + 0.5) * HS)) continue; const a = vert(p, q), b = vert(p + 1, q), c = vert(p, q + 1), d = vert(p + 1, q + 1); I.push(a, c, b, b, c, d); }
      }
      if (!I.length) continue;
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(N), 4, true)); g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(K4), 4, true)); g.setIndex(I); g.computeBoundingSphere();
      addMesh(g, mat, 'ground', cx + cz * NX);
    }
  }

  // Draws the asphalt, kerbs, paving and grass in one go: the edge of the road is read per pixel from the distance field, so it is
  // smooth at any junction and cannot flicker against the ground. Wet patches mirror the sky and whatever the height field blocks.
  function groundMaterial() {
    return shade(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, envMapIntensity: 1.25 }), s => {
      Object.assign(s.uniforms, { uField: U.field, uTiles: U.tiles, uTrace: U.trace });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vMix;').replace('#include <color_vertex>', '#include <color_vertex>\nvMix = color.a;');
      s.fragmentShader = s.fragmentShader.replace('#include <lights_pars_begin>', `#include <lights_pars_begin>
        uniform sampler2D uField; uniform highp sampler2DArray uTiles; uniform float uTrace; varying float vMix;
        vec2 gX, gY; vec4 tile(float k, float s){ return textureGrad(uTiles, vec3(vW.xz / s, k), gX / s, gY / s); }
        vec3 gN; float gWet, gRough;`)
        .replace('#include <color_fragment>', `
        gX = dFdx(vW.xz); gY = dFdy(vW.xz); vec4 fd = texture2D(uField, (vW.xz - GO + 1.) / GS); float d = fd.r, aa = clamp(fwidth(d), .015, 1.5);
        float onRoad = 1. - smoothstep(-aa, aa, d), kerbed = fd.b, kerb = onRoad < .999 ? smoothstep(-aa, aa, d) * (1. - smoothstep(.3 - aa, .3 + aa, d)) * step(.5, kerbed) * min(1., .5 / aa) : 0.;
        float setts = step(.75, fd.g), slabby = step(.25, fd.g) * (1. - setts), grass = step(.75, vMix), paved = step(.25, vMix) * (1. - grass), isRoad = step(.5, onRoad);
        vec4 t; float scale;
        if (setts > .5) t = tile(2., 1.9); else if (isRoad > .5) t = tile(0., 2.4); else if (grass > .5) t = tile(3., 7.); else if (paved > .5) t = tile(1., 2.7); else t = tile(5., 9.); if (slabby > .5) t.b = mix(.62, t.b, .35);
        vec4 big = tile(5., 61.), mid = tile(5., 13.);
        vec3 verge = vColor.rgb * (.45 + t.b * .85);
        if (slabby > .5) { vec2 j = abs(fract(vW.xz / vec2(7., 5.)) - .5) * vec2(7., 5.); vec2 jw = fwidth(vW.xz) * .7 + .035; verge *= (1. - .55 * min(1., .05 / max(jw.x, jw.y)) * max(smoothstep(jw.x, 0., 3.5 - j.x), smoothstep(jw.y, 0., 2.5 - j.y))) * (.86 + .28 * fract(sin(dot(floor(vW.xz / vec2(7., 5.) ), vec2(12.99, 78.23))) * 437.5)); }
        vec3 tar = mix(vec3(.066,.071,.076), vec3(.105,.107,.108), smoothstep(.35, .65, big.b)) * (.5 + t.b); if (setts > .5) tar = vec3(.17,.155,.135) * (.35 + t.b * 1.2);
        diffuseColor.rgb = mix(verge, tar, setts > .5 ? step(d, 25.) * onRoad : onRoad);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.36,.34,.3) * (.75 + .4 * mid.b), kerb);
        diffuseColor.rgb *= 1. - .45 * smoothstep(.9, 0., abs(d + .35)) * kerbed * onRoad;                       // gutter
        diffuseColor.rgb *= mix(1., .62, smoothstep(-1.1, .3, fd.a) * (1. - grass) * (1. - smoothstep(.3, 4., fd.a)));   // grime at the foot of walls
        // Water lies in hollows of the noise and along gutters; everything else is merely damp.
        float pool = smoothstep(.5, .6, big.b * .62 + mid.b * .42 + smoothstep(-2.2, -.2, d) * .09 * onRoad - t.a * .05);
        gWet = grass > .5 ? 0. : mix(.22, 1., pool) * mix(.75, 1., onRoad); gRough = grass > .5 ? .95 : mix(mix(.62, .4, onRoad), 0.065, pool * mix(.8, 1., onRoad));
        diffuseColor.rgb *= mix(1., .5, gWet * (1. - grass));
        gN = vec3(t.r - .5, 0., t.g - .5) * (grass > .5 ? 1.3 : mix(1., .06, pool)) * (1. - smoothstep(30., 160., length(vFogDir)));`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
        .replace('#include <normal_fragment_maps>', 'normal = normalize(normal + (viewMatrix * vec4(gN, 0.)).xyz);')
        .replace('reflectedLight.indirectSpecular *= sky;', `
          reflectedLight.directSpecular *= 1. - .9 * grass;
          // March the reflected ray through the height field: sky where it gets out, a wall in sun or shade where it does not.
          if (uTrace > .5 && gWet > .1) {
            vec3 r = reflect(normalize(vFogDir), normalize(transpose(mat3(viewMatrix)) * normal)); r.y = abs(r.y) + .004; float len = 1.6, open = 1.; vec3 wall = vec3(0.);
            float facing = smoothstep(-.1, .5, dot(normalize(-r.xz), normalize(SUN.xz)));
            for (int i = 0; i < 9; i++) { vec3 q = vW + r * len; vec4 h = shadeAt(q.xz); float hit = smoothstep(-.4, .4, h.b - q.y) * open; wall += hit * mix(vec3(.125,.14,.142), vec3(.95,.6,.36), smoothstep(-1., 1., q.y - h.r) * facing) * (q.y - vW.y < 3.6 ? vec3(1.5,1.15,.8) : vec3(1.)); open -= hit; len *= 1.62; }
            reflectedLight.indirectSpecular = reflectedLight.indirectSpecular * open + wall * EnvironmentBRDF(normal, geometryViewDir, material.specularColor, material.specularF90, material.roughness);
            // Lamps hang about 8 m up: follow the ray to that height and see whether one is there. Three tries stretch it into a streak.
            vec3 lamps = vec3(0.); for (int i = 0; i < 3; i++) { float t = (5.4 + float(i) * 2.9) / max(r.y, .012); float a = shadeAt(vW.xz + r.xz * t).a; lamps += LAMP * a * a * a * smoothstep(320., 120., t); }
            reflectedLight.indirectSpecular += lamps * open * (.06 + .5 * pow(1. - max(dot(geometryNormal, geometryViewDir), 0.), 4.)) * smoothstep(.1, .7, gWet);
          } else reflectedLight.indirectSpecular *= sky * sky;`);
    });
  }

  // ---- walls -----------------------------------------------------------------------------------------------------------
  // Zero line of the wall field as polylines, walked so that the drivable side is on n = (-tz, tx).
  function trace(O) {
    const next = new Map(), pos = new Map();
    const put = (i, j, dir) => { const a = i + j * WX, b = dir ? a + WX : a + 1, t = O[a] / (O[a] - O[b]), key = a * 2 + dir; if (!pos.has(key)) pos.set(key, [B.x0 + (i + (dir ? 0 : t)) * WS, B.z0 + (j + (dir ? t : 0)) * WS]); return key; };
    for (let j = 0; j < WZ - 1; j++) for (let i = 0; i < WX - 1; i++) {
      const c = i + j * WX, a = O[c] < 0, b = O[c + 1] < 0, d = O[c + WX] < 0, e = O[c + WX + 1] < 0; if (a === b && a === d && a === e) continue;
      const cut = []; if (a !== b) cut.push(put(i, j, 0)); if (b !== e) cut.push(put(i + 1, j, 1)); if (d !== e) cut.push(put(i, j + 1, 0)); if (a !== d) cut.push(put(i, j, 1));
      if (cut.length === 4 && a) cut.push(cut.shift());      // saddle: keep the two dry corners apart
      for (let k = 0; k < cut.length; k += 2) {
        const p = pos.get(cut[k]), q = pos.get(cut[k + 1]), mx = (p[0] + q[0]) / 2, mz = (p[1] + q[1]) / 2, nx = -(q[1] - p[1]), nz = q[0] - p[0], l = Math.hypot(nx, nz) || 1;
        const at = s => World.grid(O, WS, WX, WZ, mx + nx / l * s, mz + nz / l * s); if (at(0.4) < at(-0.4)) next.set(cut[k], cut[k + 1]); else next.set(cut[k + 1], cut[k]);
      }
    }
    const out = [];
    while (next.size) {
      const from = next.keys().next().value; let k = from; const line = [pos.get(k)]; while (next.has(k)) { const q = next.get(k); next.delete(k); line.push(pos.get(q)); k = q; }
      if (line.length > 6) out.push({ pts: line, closed: k === from });
    }
    return out;
  }
  // Kerb stones, raised a hand's breadth. Purely for the eye: wheels ignore them.
  function buildKerbs() {
    const pale = C('#b5ad9b'); for (const L of trace(road)) { const P = resample(L.pts, 1.5); for (let a = 0; a < P.length - 1; a += 32) { let run = [], part = P.slice(a, a + 33); const lay = () => { if (run.length > 2) { const p = simplify(run, 0.05, 10), n = normals(p), m = run[run.length >> 1]; bin('detail', m[0], m[1]).sweep(p, n, [[0, 0], [-0.02, 0.11], [-0.3, 0.12], [-0.32, 0.02]], i => g0(p[i][0], p[i][1]), pale); } run = []; }; for (const q of part) { const k = cls[cellAt(q[0], q[1])]; if ((k === 2 || k === 5) && !lotAt(q[0], q[1], -3)) run.push(q); else lay(); } lay(); } }
  }
  // Even 1 m steps along a line.
  function resample(p, step) {
    let len = 0; for (let i = 1; i < p.length; i++) len += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    const n = Math.max(2, Math.round(len / step)), d = len / n, out = [p[0]]; let need = d;
    for (let i = 1; i < p.length; i++) { let ax = p[i - 1][0], az = p[i - 1][1], l = Math.hypot(p[i][0] - ax, p[i][1] - az); while (l >= need && out.length < n) { const t = need / l; ax += (p[i][0] - ax) * t; az += (p[i][1] - az) * t; out.push([ax, az]); l -= need; need = d; } need -= l; }
    out.push(p[p.length - 1]); return out;
  }
  // What stands on the wall line at a point; (ix, iz) points off the road.
  function wallKind(x, z, ix, iz) {
    const q = World.nearest(x, z), ox = x + ix * 22, oz = z + iz * 22, sea = g0(ox, oz) < 1.2, lot = lotAt(x, z, 3); if (!q) return 'parapet';
    if (q.e.tunnel && q.s > TUN[0] && q.s < q.e.len - TUN[1]) return 'none';
    if (q.e.gap && (opened(x, z) || World.rampH(x - ix * 2, z - iz * 2) > 0.15)) return 'none';   // the leaf's own girders stand here
    if (lot && lot.kind === 'docks') return sea ? 'quay' : 'yard';
    if (q.e.cls === 'causeway') return 'parapet';
    if (q.e === HB[0] || q.e === HB[1]) { const s = bridgeAt(x, z).s; if (s > SPAN[0] - 6 && s < SPAN[1] + 6) return 'span'; }
    if (!TOWN.has(q.e.id) && garageBy(x, z, 12.8)) return 'none';
    if (q.e.name === 'The Ramparts') return ix * (x - RAMP_MID.x) + iz * (z - RAMP_MID.z) > 0 ? 'rampart' : 'bank';
    if (sea) return 'seawall';
    if (q.e.name === 'Ravelin Pass') return g0(ox, oz) > g0(x, z) + 3 ? 'cut' : 'rail';
    if (TOWN.has(q.e.id)) return 'town';
    return { highway: 'rail', hill: 'parapet', avenue: 'garden', alley: 'town' }[q.e.cls];
  }
  const TUN = [24, 16];                                   // tunnel mouths: metres in from H1 and from H2

  const lampPosts = [], hedge = [];
  function buildWalls() {
    const town = [], LIME = C('#cfc0b3'), COPE = C('#ded1c4'), STONE = C('#b9aaa0'), GREY = C('#a7a69e'), STEEL = C('#b8bdbf'), BRICK = C('#a8694f'), YEL = C('#ffffff');
    for (const L of trace(World.outline)) {
      let P = resample(L.pts, 1); for (let k = 0; k < 2; k++) P = P.map((p, i) => { const a = P[i - 1] || (L.closed ? P[P.length - 2] : p), b = P[i + 1] || (L.closed ? P[1] : p); return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4]; });
      if (L.closed) P.pop(); let N = P.length; if (N < 12) continue;
      const dirAt = i => { const a = P[(i - 1 + N) % N], b = P[(i + 1) % N], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l]; };   // off the road
      let K = []; for (let i = 0; i < N; i++) { if (i % 4) { K.push(K[i - 1]); continue; } const d = dirAt(i); K.push(wallKind(P[i][0], P[i][1], d[0], d[1])); }
      // Runs shorter than 9 m take their neighbour's style.
      for (let i = 0; i < N;) { let j = i; while (j < N && K[j] === K[i]) j++; if (j - i < 9 && i > 0) for (let q = i; q < j; q++) K[q] = K[i - 1]; i = j; }
      let start = 0; if (L.closed) { for (let i = 0; i < N; i++) if (K[i] !== K[(i - 1 + N) % N]) { start = i; break; } P = P.slice(start).concat(P.slice(0, start)); K = K.slice(start).concat(K.slice(0, start)); P.push(P[0]); K.push(K[K.length - 1]); N = P.length; }
      const whole = L.closed && K.every(k => k === K[0]);
      for (let i = 0; i < N - 1;) {
        let j = i; while (j < N - 1 && K[j] === K[i]) j++; const run = P.slice(i, j + 1), kind = K[i]; i = j; if (kind === 'none') continue;
        if (kind === 'town') { town.push({ P: run, closed: whole }); continue; }
        for (let a = 0; a < run.length - 1; a += 48) if (kind === 'rampart') rampart(run.slice(a, Math.min(run.length, a + 49))); else barrier(kind, run.slice(a, Math.min(run.length, a + 49)), { LIME, COPE, STONE, GREY, STEEL, BRICK });
        beside(kind, run);
      }
    }
    return town;
  }
  function barrier(kind, run, c) {
    const p = simplify(run, 0.05, 9), n = normals(p), m = run[run.length >> 1], b = bin('base', m[0], m[1]), d = bin('detail', m[0], m[1]), y = i => g0(p[i][0], p[i][1]);
    const st = { ...R.stone }, along = (step, fn) => { for (let i = step >> 1; i < run.length - 1; i += step) { const q = run[i], r = run[i + 1], l = Math.hypot(r[0] - q[0], r[1] - q[1]) || 1; frame(q[0], g0(q[0], q[1]), q[1], -(r[1] - q[1]) / l, (r[0] - q[0]) / l); fn(i); } };
    if (kind === 'seawall') { b.sweep(p, n, [[0, -0.6], [0, 0.82]], y, c.LIME, st, 13); b.sweep(p, n, [[0, 0.82], [0.1, 0.84], [0.1, 1.02], [-0.5, 1.04], [-0.5, 0.8]], y, c.COPE); b.sweep(p, n, [[-0.45, 0.8], [-0.5, -0.7], [-0.55, -2.3], [-0.6, -3.9]], y, c.STONE, st, 13); along(8, () => b.box(-0.35, 0.35, 0, 1.22, -0.6, 0.14, c.COPE)); }
    if (kind === 'parapet') { b.sweep(p, n, [[0, -0.6], [0, 0.86]], y, c.STONE, st, 13); b.sweep(p, n, [[0, 0.86], [0.07, 0.88], [0.03, 1.06], [-0.4, 1.06], [-0.45, 0.86]], y, C('#cdbfb2')); b.sweep(p, n, [[-0.42, 0.88], [-0.46, -0.65], [-0.5, -2.2], [-0.55, -3.8], [-0.6, -5.4]], y, c.STONE, st, 13); }
    // Marker posts with a reflector, standing on the coping.
    const post = (y0, o, r) => { const m2 = bin('mid', F.x, F.z); m2.box(-0.07, 0.07, y0, y0 + 0.72, o - 0.12, o, C('#f1ece0'), R.plain, 31); m2.box(-0.075, 0.075, y0 + 0.44, y0 + 0.6, o - 0.06, o + 0.02, C('#ffffff'), r, 1); };
    if (kind === 'parapet') along(9, i => post(1.02, -0.12, i % 18 < 9 ? R.lampW : R.lampR));
    if (kind === 'quay') { along(6, i => post(0.92, -0.45, i % 12 < 6 ? R.lampY : R.lampW)); along(24, () => { const m2 = bin('mid', F.x, F.z); m2.box(-0.16, 0.16, 0.9, 2, -0.62, -0.3, C('#2b3638'), R.plain, 31); m2.box(-0.18, 0.18, 1.62, 1.88, -0.64, -0.28, C('#ffffff'), R.lampW, 15); }); }
    if (kind === 'yard') along(8, i => post(1.06, -0.04, i % 16 < 8 ? R.lampY : R.lampW));
    if (kind === 'garden') { b.sweep(p, n, [[0, -0.6], [0, 0.95]], y, c.BRICK, R.blank, 25.6); b.sweep(p, n, [[0, 0.95], [0.07, 0.96], [0.07, 1.06], [-0.35, 1.06], [-0.35, 0]], y, c.COPE); along(9, () => b.box(-0.3, 0.3, 0, 1.4, -0.45, 0.08, c.COPE, R.stone)); }
    if (kind === 'yard') { b.sweep(p, n, [[0, -0.5], [0, 1.1], [-0.25, 1.1], [-0.25, -0.5]], y, c.GREY); b.sweep(p, n, [[0.02, 0.35], [0.02, 0.75]], y, C('#ffffff'), R.chev, 0); along(4, () => { d.bar(F.x, F.y + 1, F.z, F.x, F.y + 3, F.z, 0.09, c.STEEL, R.steel); }); d.sweep(p, n, [[-0.02, 2.9], [-0.02, 2.98]], y, c.STEEL, R.steel); d.sweep(p, n, [[-0.02, 2], [-0.02, 2.05]], y, c.STEEL, R.steel); }
    if (kind === 'quay') { b.sweep(p, n, [[0, -0.5], [0, 0.95], [-0.7, 0.95], [-0.7, -6]], y, c.GREY); b.sweep(p, n, [[0.02, 0.62], [0.02, 0.88]], y, C('#e8b400')); along(12, () => { b.lathe(fx(0, -0.35), F.y + 0.95, fz(0, -0.35), [[0.28, 0], [0.2, 0.3], [0.36, 0.42], [0.3, 0.6], [0, 0.64]], 8, C('#2c2f30')); d.box(-0.5, 0.5, -2.4, 0.3, -1.1, -0.72, C('#1b1c1c')); }); }
    // The bridge: a kerb and thin rails, so the bay shows between them.
    if (kind === 'span') { b.sweep(p, n, [[0, -0.6], [0, 0.34], [-0.4, 0.34], [-0.4, -0.9]], y, C('#a89c8e')); for (const h of [0.62, 0.9, 1.2]) b.sweep(p, n, [[-0.12, h], [-0.12, h + 0.07], [-0.2, h + 0.07], [-0.2, h]], y, C('#5c7f76')); along(3, i => { d.box(-0.05, 0.05, 0.3, 1.3, -0.22, -0.12, C('#3c5852'), R.plain, 15); if (i % 12 < 3) bin('mid', F.x, F.z).box(-0.07, 0.07, 1.24, 1.42, -0.24, -0.1, C('#ffffff'), R.lampY, 31); }); }
    if (kind === 'bank') { b.sweep(p, n, [[0, -0.6], [0, 0.95]], y, C('#94887c'), st, 13); b.sweep(p, n, [[0, 0.95], [0.08, 0.97], [0.05, 1.14], [-0.45, 1.14], [-0.5, 0]], y, C('#b0a496')); along(11, i => post(1.1, -0.15, R.lampW)); }
    if (kind === 'cut') { b.sweep(p, n, [[0, -0.6], [0, 1.25]], y, C('#8f8a80'), st, 13); b.sweep(p, n, [[0, 1.25], [0.05, 1.27], [0.05, 1.45], [-0.6, 1.45], [-0.7, 0.4]], y, C('#a8a297')); along(9, i => post(1.4, -0.2, i % 18 < 9 ? R.lampW : R.lampR)); }
    if (kind === 'rail') {
      b.sweep(p, n, [[0, -0.4], [0, 0.32], [-0.3, 0.32], [-0.3, -0.4]], y, c.GREY); for (const h of [0.42, 0.74]) b.sweep(p, n, [[-0.04, h], [0.02, h + 0.05], [0.02, h + 0.09], [-0.03, h + 0.13], [0.02, h + 0.17], [0.02, h + 0.21], [-0.04, h + 0.27]], y, c.STEEL, R.steel);
      along(4, i => { b.box(-0.07, 0.07, 0.2, 1.02, -0.2, -0.05, C('#7f8587'), R.steel, 29); if (i % 12 < 4) b.box(-0.06, 0.06, 0.8, 0.95, 0.02, 0.04, C('#ffffff'), R.lampY, 1); });
    }
  }
  // Things standing behind a wall that keep time as you drive past.
  function beside(kind, run) {
    const at = (i, back) => { const q = run[i], r = run[Math.min(run.length - 1, i + 1)], o = run[Math.max(0, i - 1)], l = Math.hypot(r[0] - o[0], r[1] - o[1]) || 1; return [q[0] + (r[1] - o[1]) / l * back, q[1] - (r[0] - o[0]) / l * back]; };
    if (kind === 'rail') for (let i = 6; i < run.length - 6; i += 15) { const [x, z] = at(i, 5 + rnd()); if (wallAt(x, z) > 3.5 && g0(x, z) > 2) tree('poplar', x, z, rr(0.85, 1.15)); }
    if (kind === 'cut') for (let i = 4; i < run.length - 3; i += 4) { const [x, z] = at(i, rr(2.5, 9)); if (wallAt(x, z) > 2) boulder(x, g0(x, z) - 0.6, z, rr(1.4, 3.8)); if (i % 12 === 4) { const [u, w] = at(i, rr(7, 13)); if (wallAt(u, w) > 5) tree('pine', u, w, rr(0.9, 1.5)); } }
    if (kind === 'rampart') for (let i = 72; i < run.length - 30; i += 144) { const [x, z] = at(i, 5.6); if (wallAt(x, z) > 5.2 && !kept(x, z, 6)) bastion(x, z); }
    if (kind === 'bank') for (let i = 9; i < run.length - 8; i += rr(9, 22) | 0) { const [x, z] = at(i, rr(5, 11)); if (wallAt(x, z) > 4 && g0(x, z) > 2) tree(rnd() < 0.6 ? 'pine' : 'broad', x, z, rr(0.8, 1.3)); }
    if (kind === 'garden') for (let i = 0; i < run.length - 6; i += 6) hedge.push([at(i, 0.9), at(i + 6, 0.9), run[i]]);
    if (kind === 'seawall' || kind === 'parapet' || kind === 'rampart') for (let i = 4; i < run.length - 2; i += 3) { const [x, z] = at(i, rr(5, 15)), y = g0(x, z); if (y < 3.4 && y > -3.4 && wallAt(x, z) > 2) boulder(x, y - 0.3, z, rr(0.7, 2.3)); }
    if (kind === 'garden') for (let i = 16; i < run.length - 16; i += rr(27, 40) | 0) { const back = rr(12, 17), [x, z] = at(i, back), [fx0, fz0] = at(i, 0), l = Math.hypot(x - fx0, z - fz0); if (wallAt(x, z) > back * 0.85 && !kept(x, z, 10) && top[cellAt(x, z)] < g0(x, z) + 1) villa(x, z, (fx0 - x) / l, (fz0 - z) / l); }
  }
  function boulder(x, y, z, s) {
    const b = bin('detail', x, z), c = C(pick(['#8a8475', '#9a9484', '#7a7567'])), p = [], a0 = rnd() * TAU; b.room(24, 24);
    for (let i = 0; i < 5; i++) { const a = a0 + i / 5 * TAU, r = s * rr(0.8, 1.2); p.push([x + Math.cos(a) * r, y + rr(-0.2, 0.3) * s, z + Math.sin(a) * r]); }
    const t = [x + rr(-0.3, 0.3) * s, y + s * rr(0.7, 1.05), z + rr(-0.3, 0.3) * s]; for (let i = 0; i < 5; i++) { const q = p[i], r = p[(i + 1) % 5], u = [lerp(q[0], t[0], 0.45), lerp(y, t[1], 0.85), lerp(q[2], t[2], 0.45)], w = [lerp(r[0], t[0], 0.45), lerp(y, t[1], 0.85), lerp(r[2], t[2], 0.45)]; b.quad(r[0], r[1], r[2], q[0], q[1], q[2], u[0], u[1], u[2], w[0], w[1], w[2], c); b.quad(w[0], w[1], w[2], u[0], u[1], u[2], t[0], t[1], t[2], t[0], t[1], t[2], c); }
  }

  // ---- buildings --------------------------------------------------------------------------------------------------------
  const LIMES = ['#fffaf0', '#f6ead2', '#efe0c4', '#fff3dc', '#e8dcc6'], PLAST = ['#f5e6c4', '#eed9b4', '#e9cfae', '#dfe0cd', '#f0dfd0', '#d9dccf'], BRICKS = ['#ffffff', '#ffe9dc', '#f0dcd2', '#fff2e4'];
  const SOOTS = ['#8f7a72', '#ffffff', '#bfa59b', '#d9c3b8', '#a99086'];
  const STYLE = {
    lime: { up: 'ashlar', gf: ['shopA', 'shopB', 'shopC', 'shopD', 'bank'], tint: LIMES, side: ['#d8cbb0', '#c9b594'], trim: '#e6dbc4', roof: ['flat', 'mansard', 'mansard'] },
    brick: { up: 'brick', gf: ['shopA', 'shopB', 'shopC', 'shopD'], tint: BRICKS, side: ['#a86a50', '#955a44'], trim: '#dccfb8', roof: ['flat', 'gable', 'gable'] },
    plaster: { up: 'plaster', gf: ['shopD', 'shopB', 'shopC', 'shopA', 'arcade'], tint: PLAST, side: ['#dccbae', '#c9b799'], trim: '#f0e6d2', roof: ['mansard', 'gable', 'mansard'] },
    hotel: { up: 'hotel', gf: ['arcade', 'arcade', 'arcade', 'shopC'], tint: ['#fff8ea', '#fbeccd', '#e9ecdd', '#f6e2c8', '#fff8ea'], side: ['#e2d6c0', '#d2c6ae'], trim: '#fbf5e8', roof: ['flat', 'mansard', 'mansard'] },
    office: { up: 'office', gf: ['bank', 'shopB', 'shopD'], tint: LIMES, side: ['#c9bfa9', '#b8ad97'], trim: '#ded5c2', roof: ['flat'] },
    ware: { up: 'ware', gf: ['dockG'], tint: BRICKS, side: ['#86503d', '#784636'], trim: '#a8957c', roof: ['saw', 'gable', 'flat'] },
    mill: { up: 'millw', gf: ['millG'], tint: ['#ffffff', '#d9c3b8', '#c4b0a8', '#f0dcd0'], side: ['#4b3029', '#3f2a26', '#553a31'], trim: '#8f8577', roof: ['saw2', 'saw2', 'gable', 'flat'], uh: 4.1 },
    shed: { up: 'millw', gf: ['millG'], tint: ['#d9c3b8', '#ffffff', '#c4b0a8'], side: ['#4b3029', '#3f2a26'], trim: '#8f8577', roof: ['saw2'], uh: 4.1 },
    row: { up: 'terr', gf: ['shopA', 'shopB', 'shopC', 'shopD'], tint: SOOTS, side: ['#4f342c', '#432e28'], trim: '#9b907f', roof: ['gable'], uh: 3.1 },
    work: { up: 'millw', gf: ['workG'], tint: ['#ffffff'], side: ['#6a4a40'], trim: '#c9bfae', roof: ['saw2'], uh: 4.1 },
  };
  function styleAt(x, z, e) {
    const mix = (...a) => { let r = rnd(); for (let i = 0; i < a.length; i += 2) if ((r -= a[i + 1]) < 0) return a[i]; return a[0]; };
    if (inRavelin(x, z)) return ravelinAt(x, z);
    if (e && e.name === 'The Strand') return [mix('hotel', 0.72, 'plaster', 0.18, 'office', 0.1), rr(5, 7.9) | 0];
    if (x < -440 || (x > 470 && z > 260)) return [mix('ware', 0.5, 'brick', 0.42, 'plaster', 0.08), rr(3, 5.6) | 0];
    if (z < -200) return [mix('plaster', 0.45, 'lime', 0.35, 'brick', 0.2), rr(3, 5.9) | 0];
    const mid = clamp(1 - Math.hypot(x, z - 60) / 560, 0, 1); return [mix('lime', 0.42, 'office', 0.2, 'brick', 0.2, 'plaster', 0.18), rr(4, 6) + mid * rr(0, 4) | 0];
  }

  const sides = [], SHOP = ['#ffffff', '#f1e4d2', '#dde6e2', '#f3dfd6'].map(h => C(h)), sr = seeded(311);
  // front: points left to right as seen from the street. back: the inner corners, right to left. Sides are party walls.
  function building(front, back, kind, floors, o = {}) {
    const S = STYLE[kind], P = front, ring = P.concat(back), n = P.length, quad = n === 2 && back.length === 2, cx = ring.reduce((s, p) => s + p[0], 0) / ring.length, cz = ring.reduce((s, p) => s + p[1], 0) / ring.length, b = bin('base', cx, cz), M = bin('mid', cx, cz), d = bin('detail', cx, cz);
    let lo = 1e9, hi = -1e9, len = 0; for (const p of P) { const g = g0(p[0], p[1]); lo = Math.min(lo, g); hi = Math.max(hi, g); } for (const p of back) lo = Math.min(lo, g0(p[0], p[1])); for (let i = 1; i < n; i++) len += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
    const base = hi + 0.12, bot = lo - 1, gf = o.gf || pick(S.gf), GH = 4, UH = S.uh || (kind === 'hotel' ? 3.7 : kind === 'ware' ? 3.8 : 3.4), ht = GH + (floors - 1) * UH, T = base + ht, tint = C(o.tint || pick(S.tint)), white = C('#ffffff'), side = C(pick(S.side)), trim = C(S.trim), N = normals(P);
    const bays = Math.max(2, 2 * Math.round(len / 6.6)), u0 = (rnd() * 4 | 0) / 4, wall = (a, c, y0, y1, r, ua, uc, k) => b.quad(a[0], y0, a[1], c[0], y0, c[1], c[0], y1, c[1], a[0], y1, a[1], k, { u0: ua, u1: uc, v0: r.v0, v1: r.v1 });
    stand(ring, T + 0.6);
    // Street side.
    let s = 0; for (let i = 0; i < n - 1; i++) { const l = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]), ua = u0 + s / len * bays / 8, uc = u0 + (s + l) / len * bays / 8; s += l; { const k = Math.ceil((base - lo + 0.2) / 1.5), w = l / 13; for (let q = 0; q < k; q++) wall(P[i], P[i + 1], base - (q + 1) * 1.5, base - q * 1.5, R.stone, u0 + s / 13 - w, u0 + s / 13, C('#a99d86')); } wall(P[i], P[i + 1], base, base + GH, R[gf], ua, uc, gf[0] === 's' ? SHOP[Math.abs(cx * 7 + cz * 3 | 0) % 4] : tint); for (let f = 1; f < floors; f++) wall(P[i], P[i + 1], base + GH + (f - 1) * UH, base + GH + f * UH, R[S.up], ua, uc, tint); }
    M.sweep(P, N, [[0.3, -0.7], [0.3, 0.42], [0.22, 0.5], [0, 0.52]], i => g0(P[i][0], P[i][1]), C('#a79c86'));     // plinth on the wall line
    // Party walls and the back.
    for (let i = n - 1; i < ring.length; i++) { const a = ring[i], c = ring[(i + 1) % ring.length], rear = quad && i === n, l = Math.hypot(c[0] - a[0], c[1] - a[1]), k = rear ? Math.max(1, Math.round(l / 3.2)) / 8 : l / 25.6; const windows = rear && o.lite, st = windows ? 1 : 2, parts = [[bot, base + GH, R.blank, side]]; for (let f = 1; f < floors; f += st) parts.push([base + GH + (f - 1) * UH, base + GH + Math.min(floors - 1, f + st - 1) * UH, windows ? R[S.up] : R.blank, windows ? tint : side]);
      sides.push({ a, c, l, u0, u1: u0 + k, parts, b, base, T, UH, plain: !rear && l > 6, side, trim });
      if (!rear && quad && l > 9 && floors > 3 && rnd() < 0.4) rnd(); }   // keeps the street layout as it was
    // Cornice, string course.
    const y = () => T; M.sweep(P, N, [[0, -0.55], [0.14, -0.5], [0.16, -0.22], [0.5, -0.04], [0.52, 0.14], [0, 0.2]], y, trim); d.sweep(P, N, [[0, GH - 0.28], [0.24, GH - 0.2], [0.24, GH], [0, GH + 0.06]], () => base, trim);
    let roof = o.roof || pick(S.roof); if (!quad) roof = 'flat';
    if (roof === 'flat') {
      b.sweep(P, N, [[0, 0.18], [0, 0.95], [-0.3, 0.95], [-0.3, 0]], y, trim); b.poly(ring, T + 0.02, C('#8a867c'), R.plain);
      for (let i = n - 1; i < ring.length; i++) { const a = ring[i], c = ring[(i + 1) % ring.length]; M.sweep([a, c], normals([a, c]), [[0, 0], [0, 0.6], [-0.25, 0.6], [-0.25, 0]], y, side); }
    } else if (roof === 'saw2') {   // teeth along the street: glass to one side, slate to the other
      const m = Math.max(2, Math.round(len / 5.2)), L = (f, g, h) => { const p = [lerp(P[0][0], P[n - 1][0], f), lerp(P[0][1], P[n - 1][1], f)], q = [lerp(back[1][0], back[0][0], f), lerp(back[1][1], back[0][1], f)]; return [lerp(p[0], q[0], g), T + h, lerp(p[1], q[1], g)]; }, D = Math.hypot(P[0][0] - back[1][0], P[0][1] - back[1][1]), gl = { ...R.office, u0: 0, u1: Math.round(D / 3.2) / 8 }, sl = { ...R.slate, u0: 0, u1: D / 9 }, gb = { ...R.blank, u0: 0, u1: 0.25 };
      for (let k = 0; k < m; k++) { const a = k / m, c = (k + 1) / m; b.quad(...L(a, 1, 0.2), ...L(a, 0, 0.2), ...L(a, 0, 3.1), ...L(a, 1, 3.1), C('#a3adac'), gl); b.quad(...L(c, 0, 0.1), ...L(c, 1, 0.1), ...L(a, 1, 3.1), ...L(a, 0, 3.1), C('#b4bec5'), sl); b.quad(...L(a, 0, 0), ...L(c, 0, 0), ...L(a, 0, 3.1), ...L(a, 0, 3.1), side, gb); b.quad(...L(c, 1, 0), ...L(a, 1, 0), ...L(a, 1, 3.1), ...L(a, 1, 3.1), side, gb); M.bar(...L(a, -0.01, 3.2), ...L(c, -0.01, 0.2), 0.26, trim); }
      stand(ring, T + 1.8);
    } else {
      const D = Math.hypot(P[0][0] - back[1][0], P[0][1] - back[1][1]), prof = roof === 'mansard' ? [[0, 0.15], [1.3 / D, 3], [0.5, 4], [1 - 1.3 / D, 3], [1, 0]] : roof === 'saw' ? [[0, 0.15], [0.02, 0.9], [0.3, 0.9], [0.3, 3], [0.62, 0.9], [0.62, 3], [0.98, 0.9], [1, 0]] : [[-0.4 / D, 0], [0.5, D * 0.33], [1 + 0.3 / D, -0.1]];
      const A = prof.map(([f, h]) => [lerp(P[0][0], back[1][0], f), T + h, lerp(P[0][1], back[1][1], f)]), Z = prof.map(([f, h]) => [lerp(P[1][0], back[0][0], f), T + h, lerp(P[1][1], back[0][1], f)]);
      for (let k = 0; k < prof.length - 1; k++) { const lit = roof === 'saw' && prof[k][0] === prof[k + 1][0]; b.quad(...A[k], ...Z[k], ...Z[k + 1], ...A[k + 1], lit ? white : C(o.copper ? '#ffffff' : '#e9eef0'), lit ? { ...R.office, u0: 0, u1: Math.round(len / 3) / 8 } : o.copper ? { ...R.copper } : { ...R.slate, u0: 0, u1: len / 9 }); }
      for (const [L, dir] of [[A, 1], [Z, -1]]) for (let k = 1; k < L.length - 1; k++) { const a = L[0], p = L[k], q = L[k + 1]; if (dir > 0) b.quad(...a, ...p, ...q, ...q, side, R.plain); else b.quad(...a, ...q, ...p, ...p, side, R.plain); }
      stand(ring, T + 2.4);
    }
    if (!quad) { corner(b, P, N, T, base, kind, trim); if (o.lite) return T; }
    // Roof clutter: stacks on the party walls, then a tank, a hut or a skylight.
    const mid = (f, g) => [lerp(lerp(P[0][0], P[n - 1][0], f), lerp(back[back.length - 1][0], back[0][0], f), g), lerp(lerp(P[0][1], P[n - 1][1], f), lerp(back[back.length - 1][1], back[0][1], f), g)];
    const tx = P[n - 1][0] - P[0][0], tz = P[n - 1][1] - P[0][1], tl = Math.hypot(tx, tz) || 1, set = (f, g) => { const p = mid(f, g); frame(p[0], T, p[1], -tz / tl, tx / tl); };
    if (kind !== 'office' && quad) for (const f of [0.03, 0.97]) if (rnd() < 0.62 && roof !== 'saw2') { set(f, rr(0.35, 0.6)); const h = roof === 'flat' ? 2.3 : roof === 'gable' ? 5.6 : 5.4; b.box(-0.45, 0.45, 0, h, -1.1, 1.1, side, R.plain); M.box(-0.55, 0.55, h - 0.35, h - 0.15, -1.2, 1.2, trim); for (let k = -1; k < 2; k++) d.tube(fx(0, k * 0.65), fz(0, k * 0.65), F.y + h, F.y + h + 0.75, 0.2, 0.15, 6, C('#a8583a')); }
    if (roof === 'flat' && quad) {
      const q = rnd(); set(rr(0.3, 0.7), rr(0.45, 0.7));
      if (q < 0.28) { for (const [a, k] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) M.bar(fx(a, k), F.y, fz(a, k), fx(a * 0.9, k * 0.9), F.y + 2.4, fz(a * 0.9, k * 0.9), 0.18, C('#4b4a45')); M.lathe(F.x, F.y + 2.3, F.z, [[1.6, 0], [1.6, 2.4], [1.75, 2.45], [0, 3.6]], 10, C('#7d6a53'), R.wood); }
      else if (q < 0.6) { b.box(-1.8, 1.8, 0, 2.7, -1.6, 1.6, side); b.box(-2, 2, 2.7, 2.9, -1.8, 1.8, trim); }
      else if (q < 0.85) { b.box(-2.6, 2.6, 0, 0.5, -1.2, 1.2, C('#6b6f6c')); b.lq(-2.6, 0.5, 1.2, 2.6, 0.5, 1.2, 2.6, 1.5, 0, -2.6, 1.5, 0, C('#93a6ac'), R.water); b.lq(2.6, 0.5, -1.2, -2.6, 0.5, -1.2, -2.6, 1.5, 0, 2.6, 1.5, 0, C('#93a6ac'), R.water); }
      if (rnd() < 0.35) { set(rr(0.2, 0.8), 0.3); d.bar(F.x, F.y, F.z, F.x, F.y + 4.5, F.z, 0.07, C('#3c4040')); for (let k = 0; k < 4; k++) d.bar(fx(-0.7 + k * 0.1, 0), F.y + 4.4 - k * 0.35, fz(-0.7 + k * 0.1, 0), fx(0.7 - k * 0.1, 0), F.y + 4.4 - k * 0.35, fz(0.7 - k * 0.1, 0), 0.05, C('#3c4040')); }
      if (o.board && len > 11) { set(0.5, 0.12); const w = 4.6; b.lq(-w, 1.6, 0, w, 1.6, 0, w, 5.2, 0, -w, 5.2, 0, white, R['ad' + (rnd() * 5 | 0)]); b.lq(w, 1.6, -0.1, -w, 1.6, -0.1, -w, 5.2, -0.1, w, 5.2, -0.1, C('#4a4c48')); for (const a of [-3.6, 0, 3.6]) { b.bar(fx(a, -0.1), F.y, fz(a, -0.1), fx(a, -0.1), F.y + 5.2, fz(a, -0.1), 0.16, C('#4a4c48')); b.bar(fx(a, -2), F.y, fz(a, -2), fx(a, -0.1), F.y + 4, fz(a, -0.1), 0.12, C('#4a4c48')); } }
    }
    if (n !== 2 || o.lite) return T;
    if (kind === 'mill' && floors > 2) { frame(P[0][0], base, P[0][1], N[0][0], N[0][1]); hoist(M, d, (Math.floor(rrs(0.2, 0.8) * bays) + 0.5) * len / bays, floors, UH, ht); }
    // Relief on the street wall.
    frame(P[0][0], base, P[0][1], N[0][0], N[0][1]); const bw = len / bays, one = k => { const u = u0 + k / 8; return { u0: u, u1: u + 1 / 8, v0: R[S.up].v0, v1: R[S.up].v1 }; };
    if (gf[0] === 's') for (let k = 0; k < bays; k += 2) if (rnd() < 0.5) { const c = C(pick(['#d98f7a', '#8fb0a4', '#d9c08a', '#9aa9b5', '#c97a62'])), a0 = (k + 0.12) * bw, a1 = (k + 1.88) * bw, r = { ...R.awn, u1: R.awn.u0 + (R.awn.u1 - R.awn.u0) }, t0 = 3.05, t1 = 2.55; d.lq(a0, t1, 1.35, a1, t1, 1.35, a1, t0, 0.02, a0, t0, 0.02, c, r); d.lq(a1, t1 - 0.02, 1.35, a0, t1 - 0.02, 1.35, a0, t0 - 0.02, 0.02, a1, t0 - 0.02, 0.02, C('#6d675c')); d.lq(a0, t1 - 0.24, 1.35, a1, t1 - 0.24, 1.35, a1, t1, 1.35, a0, t1, 1.35, c, r); d.lq(a1, t1 - 0.24, 1.34, a0, t1 - 0.24, 1.34, a0, t1, 1.34, a1, t1, 1.34, c, r); }
    if (gf[0] === 's' && rnd() < 0.75) { const a = (2 * (rnd() * bays / 2 | 0) + 0.05) * bw + 0.3; d.box(a - 0.05, a + 0.05, 3.3, 4.3, 0.35, 1.25, C(pick(['#1f3b36', '#6a2a22', '#e2d7bd', '#26313a', '#b98a2e'])), R.gloss, 63); d.box(a - 0.03, a + 0.03, 4.3, 4.36, 0, 1.3, C('#22282a'), R.plain, 63); }
    if (kind === 'hotel' || (kind === 'plaster' && rnd() < 0.4)) {
      const every = kind === 'hotel' ? 2 : 4, off = rnd() < 0.5 ? 0 : 1; for (let k = off; k < bays; k += every) { const a = (k + 0.5) * bw, w = 1.32, r = one(k), y1 = GH + (floors - 1) * UH; for (let f = 1; f < floors; f++) { const h0 = GH + (f - 1) * UH, h1 = h0 + UH, sd = { ...r, u0: lerp(r.u0, r.u1, 0.02), u1: lerp(r.u0, r.u1, 0.2) }; d.lq(a - w * 0.72, h0, 0.85, a + w * 0.72, h0, 0.85, a + w * 0.72, h1, 0.85, a - w * 0.72, h1, 0.85, tint, { ...r, u0: lerp(r.u0, r.u1, 0.2), u1: lerp(r.u0, r.u1, 0.8) }); d.lq(a - w, h0, 0, a - w * 0.72, h0, 0.85, a - w * 0.72, h1, 0.85, a - w, h1, 0, tint, sd); d.lq(a + w * 0.72, h0, 0.85, a + w, h0, 0, a + w, h1, 0, a + w * 0.72, h1, 0.85, tint, sd); d.box(a - w * 0.78, a + w * 0.78, h0 - 0.1, h0 + 0.12, 0, 0.95, trim, R.plain, 49); } d.box(a - w * 0.85, a + w * 0.85, y1 - 0.12, y1 + 0.1, 0, 1, trim, R.plain, 61); d.box(a - w * 0.72, a + w * 0.72, GH - 0.35, GH + 0.02, 0, 0.7, trim, R.plain, 61); }
    } else if ((kind === 'lime' || kind === 'plaster') && floors > 2) {
      for (const f of rnd() < 0.6 ? [1] : [1, floors - 1]) { const h0 = GH + (f - 1) * UH + 0.2, a0 = bw * 0.12, a1 = len - bw * 0.12; d.box(a0, a1, h0 - 0.18, h0, 0, 0.8, trim, R.plain, 61); d.box(a0, a1, h0 + 0.86, h0 + 0.93, 0.72, 0.79, C('#23292b'), R.plain, 51); for (let a = a0; a <= a1; a += 0.6) d.box(a - 0.02, a + 0.02, h0, h0 + 0.88, 0.74, 0.77, C('#23292b'), R.plain, 9); }
    }
    if (roof === 'mansard') for (let k = 0; k < bays; k++) { const a = (k + 0.5) * bw, r = one(k), q = { u0: lerp(r.u0, r.u1, 0.26), u1: lerp(r.u0, r.u1, 0.74), v0: lerp(r.v0, r.v1, 0.08), v1: lerp(r.v0, r.v1, 0.9) }, h = ht; b.lq(a - 0.62, h + 0.6, -0.25, a + 0.62, h + 0.6, -0.25, a + 0.62, h + 2.35, -0.25, a - 0.62, h + 2.35, -0.25, tint, q); d.box(a - 0.78, a + 0.78, h + 2.35, h + 2.5, -1.4, -0.08, C('#86b09f'), R.copper, 61); d.lq(a - 0.64, h + 0.5, -1.2, a - 0.64, h + 0.5, -0.25, a - 0.64, h + 2.35, -0.25, a - 0.64, h + 2.35, -1.2, trim); d.lq(a + 0.64, h + 0.5, -0.25, a + 0.64, h + 0.5, -1.2, a + 0.64, h + 2.35, -1.2, a + 0.64, h + 2.35, -0.25, trim); }
    if (kind === 'office') for (let k = 0; k <= bays; k++) d.box(k * bw - 0.2, k * bw + 0.2, GH, ht - 0.5, 0, 0.28, trim, R.plain, 13);
    return T;
  }
  // Party walls. What a neighbour hides is never built; what shows gets the leftovers of a city: old lettering, bricked-up
  // windows, soil pipes, vents, ivy.
  function finishSides() {
    for (const s of sides) {
      const { a, c, l, b } = s, nx = -(c[1] - a[1]) / l, nz = (c[0] - a[0]) / l, hid = Math.min(...[0.12, 0.5, 0.88].map(t => top[cellAt(lerp(a[0], c[0], t) + nx * 2.8, lerp(a[1], c[1], t) + nz * 2.8)])) - 3;
      if (hid > s.T) continue;
      for (const [y0, y1, r, k] of s.parts) if (y1 > hid) b.quad(a[0], y0, a[1], c[0], y0, c[1], c[0], y1, c[1], a[0], y1, a[1], k, { u0: s.u0, u1: s.u1, v0: r.v0, v1: r.v1 });
      const from = Math.max(s.base, hid), tall = s.T - from; if (!s.plain || tall < 5) continue;
      const d = bin('detail', a[0], a[1]), open = from < s.base + 2, q = sr(), h = s.T - s.base; frame(a[0], s.base, a[1], nx, nz);
      const flat = (B2, x0, x1, y0, y1, k, r, o = 0.05) => B2.lq(x0, y0, o, x1, y0, o, x1, y1, o, x0, y1, o, k, r), y0 = from - s.base;
      if (q < 0.42 && l > 8 && tall > 7) { const w = Math.min(l - 1.2, 12), y = y0 + tall * rrs(0.62, 0.76); flat(b, l / 2 - w / 2, l / 2 + w / 2, y, y + w * 0.19, s.side, R['ghost' + (sr() * 4 | 0)]); }
      else if (q < 0.55 && l > 9 && tall > 7) { const y = y0 + tall * 0.6; flat(b, l / 2 - 4, l / 2 + 4, y - 1.6, y + 1.6, C('#cfc6b4'), R['ad' + (sr() * 5 | 0)]); }
      if (sr() < 0.7) { const cols = l > 10 ? [0.24, 0.76] : [0.3], skip = sr(); for (const f of cols) for (let y = 4.8; y < h - 2; y += s.UH) if (y > y0 && !(q < 0.55 && y > y0 + tall * 0.4 && y < y0 + tall * 0.9) && (skip * 7 + y) % 1 > 0.25) flat(d, f * l - 0.62, f * l + 0.62, y, y + 1.9, s.side, R.bwin); }
      if (sr() < 0.75) { const x = l * (sr() < 0.5 ? 0.08 : 0.92), k = C(sr() < 0.5 ? '#3a4442' : '#6b5a4a'); d.box(x - 0.07, x + 0.07, Math.max(0, y0), h - 0.4, 0.04, 0.2, k, R.plain, 13); d.box(x - 0.2, x + 0.2, h - 0.75, h - 0.35, 0.02, 0.32, k, R.plain, 31); }
      if (open && sr() < 0.6) for (let k = 0; k < 2; k++) { const x = l * (0.42 + k * 0.17), y = 2.6 + k * 0.5; d.box(x - 0.4, x + 0.4, y, y + 0.7, 0, 0.22, C('#dfe2dc'), R.vent, 29); }
      if (open && sr() < 0.32) { const g = bin('leaf', a[0], a[1]), x = l * rrs(0.25, 0.75), n = 3 + (sr() * 3 | 0); for (let k = 0; k < n; k++) { const w = 2.5 - k * 0.3, y = 1.2 + k * 1.9, o = x + (sr() - 0.5) * 1.8; g.room(4, 6); const i = g.n, r = LEAF.broad; for (const [p, e, u, v] of [[-1, -1, r.u0, r.v0], [1, -1, r.u1, r.v0], [1, 1, r.u1, r.v1], [-1, 1, r.u0, r.v1]]) g.v(fx(o + p * w, 0.14 + k * 0.03), F.y + y + e * w * 0.9, fz(o + p * w, 0.14 + k * 0.03), nx * 0.9, 0.4, nz * 0.9, u, v, C(['#9fb27c', '#b4b87c', '#c78a5c'][n % 3])); g.idx(i, i + 1, i + 2); g.idx(i, i + 2, i + 3); } }
    }
    sides.length = 0;
  }
  const rrs = (a, b) => a + (b - a) * sr();
  // Street corners get a drum and a copper dome, so junctions read as places.
  function corner(b, P, N, T, base, kind, trim) {
    if (kind === 'mill') return stairTower(b, P, N, base, T); if (STYLE[kind].uh || kind === 'ware') return; const i = P.length >> 1, r = 2.7, x = P[i][0] - N[i][0] * (r - 0.4), z = P[i][1] - N[i][1] * (r - 0.4), h = 3.4;
    b.lathe(x, T, z, [[r, -0.2], [r, h]], 12, C('#fff6e4'), { u0: 0, u1: 0.75, v0: R.ashlar.v0, v1: R.ashlar.v1 }); b.lathe(x, T + h, z, [[r, -0.1], [r + 0.4, 0.1], [r + 0.4, 0.35], [r, 0.4]], 12, trim);
    b.lathe(x, T + h + 0.4, z, [[r, 0], [r * 0.95, 0.9], [r * 0.72, 2], [r * 0.36, 2.9], [0.35, 3.3]], 12, C('#ffffff'), R.copper); b.lathe(x, T + h + 3.6, z, [[0.4, 0], [0.35, 0.9], [0.55, 1], [0, 2.6]], 6, C('#a9c8ba')); disc(x, z, r, T + 6);
  }

  // Splits a run of town wall into plots: corner plots first, then the straights between them.
  function plots(run) {
    let P = run.P, n = P.length; if (n < 8) return; const wrap = run.closed;
    const get = i => (wrap ? P[((i % (n - 1)) + n - 1) % (n - 1)] : P[clamp(i, 0, n - 1)]);
    const turnAt = i => { const a = get(i - 6), b = get(i), c = get(i + 6); return angleTo(Math.atan2(b[1] - a[1], b[0] - a[0]), Math.atan2(c[1] - b[1], c[0] - b[0])); };
    if (wrap) { let s = 0, q = 9; for (let i = 0; i < n; i += 3) { const t = Math.abs(turnAt(i)) + Math.abs(turnAt(i + 12)) + Math.abs(turnAt(i - 12)); if (t < q) { q = t; s = i; } } s %= n - 1; P = P.slice(s, n - 1).concat(P.slice(0, s + 1)); n = P.length; }
    const off = i => { const a = get(i - 2), b = get(i + 2), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l]; };
    const meet = (i, j) => { const a = get(i), b = get(j), u = off(i), v = off(j), k = u[0] * v[1] - u[1] * v[0]; if (Math.abs(k) < 0.15) return null; const dx = b[0] - a[0], dz = b[1] - a[1]; return { s: (dx * v[1] - dz * v[0]) / k, t: (dx * u[1] - dz * u[0]) / k, x: a[0] + u[0] * (dx * v[1] - dz * v[0]) / k, z: a[1] + u[1] * (dx * v[1] - dz * v[0]) / k }; };
    const cuts = []; for (let i = 3; i < n - 3; i++) if (Math.abs(turnAt(i)) > 0.5) { let j = i; while (j < n - 3 && Math.abs(turnAt(j)) > 0.5) j++; const c = (i + j) >> 1; let h = (j - i >> 1) + 3, best = null; for (; h < 26; h++) { if (c - h < 1 || c + h > n - 2) break; const m = meet(c - h, c + h); if (m && m.s > 9 && m.t > 9) { best = m; break; } } if (best && best.s < 26 && best.t < 26) cuts.push({ a: c - h, b: c + h, m: best }); i = j; }
    for (let k = 1; k < cuts.length; k++) if (cuts[k].a < cuts[k - 1].b) { cuts.splice(k, 1); k--; }
    let at = 0; const straight = (a, b) => { let left = b - a; while (left > 3) {
      const here = P[Math.min(n - 1, a + 9)], bay = garageBy(...here, 15);
      if (bay && left > 13) { const w = left < 34 ? left : 25; plot(P, a, a + w, off, null, ['work', 2]); a += w; left -= w; continue; }
      if (inRavelin(...here)) {
        const s = ravelinAt(...here); if (s[0] === 'terrace' && left > 11) { const row = newRow(), k = Math.min(rr(4, 9.9) | 0, left / 6 | 0); for (let q = 0; q < k; q++, a += 6, left -= 6) terrace(P, a, a + 6, off, row, q); continue; }
        let w = s[0] === 'mill' || s[0] === 'shed' ? rr(18, 27) | 0 : 13; if (left - w < 9) w = left; if (w > 32) w = left >> 1; plot(P, a, a + w, off, null, s[0] === 'terrace' ? ['row', 2] : s); a += w; left -= w; continue; } let w = rr(11, 21) | 0; if (left - w < 9) w = left; if (w > 26) w = left >> 1; plot(P, a, a + w, off, null); a += w; left -= w; } };
    for (const c of cuts) { straight(at, c.a); plot(P, c.a, c.b, off, c.m); at = c.b; } straight(at, n - 1);
  }
  // One house in a street front, on the wall line like everything else. Falls back to a garden where there is no depth.
  function terrace(P, i, j, off, row, k) {
    const o = off((i + j) >> 1), a = [P[i][0] + o[0] * 0.3, P[i][1] + o[1] * 0.3], b = [P[j][0] + o[0] * 0.3, P[j][1] + o[1] * 0.3]; let d = 9; while (d > 5 && Math.min(wallAt(a[0] + o[0] * d, a[1] + o[1] * d), wallAt(b[0] + o[0] * d, b[1] + o[1] * d)) < d - 2.7) d -= 1;
    if (d <= 5 || kept(a[0] + o[0] * 6, a[1] + o[1] * 6, 5)) return garden(P.slice(i, j + 1)); house(a, b, -o[0], -o[1], d, row, k);
  }
  let lastKind = '';
  function plot(P, i, j, off, m, set) {
    const a = off(i), c = off(j), k = (i + j) >> 1, e = World.nearest(P[k][0], P[k][1]).e, ins = (q, o, d) => [P[q][0] + o[0] * d, P[q][1] + o[1] * d];
    const front = simplify(P.slice(i, j + 1).map((p, q) => { const o = off(i + q); return [p[0] + o[0] * 0.3, p[1] + o[1] * 0.3]; }), 0.12);
    let back = null; if (m) { if (wallAt(m.x, m.z) > 4) back = [[m.x, m.z]]; }
    if (!back) { let d = rr(11, 15); const o = off(k); while (d > 4.5 && Math.min(wallAt(...ins(i, a, d)), wallAt(...ins(j, c, d)), wallAt(...ins(k, o, d))) < d - 2.7) d -= 0.75;   // 2.7: the wall field is rounded by about that much where two streets are equally near
      if (d > 5) back = [ins(j, c, d), ins(i, a, d)]; }
    const mid = P[k], o = off(k), [kind, floors] = set || [1, 2, 3].reduce(q => (q && q[0] !== lastKind ? q : styleAt(mid[0], mid[1], e)), null), free = kept(mid[0] + o[0] * 7, mid[1] + o[1] * 7, 7) || (!m && !(set && set[0] === 'work') && j - i > 12 && rnd() < 0.055);
    if (back) for (let q = 0; q <= 6 && back; q++) { const u = q / 6, x = lerp(back[back.length - 1][0], back[0][0], u), z = lerp(back[back.length - 1][1], back[0][1], u); if (wallAt(x, z) < 1) back = null; }
    if (!back || free) return garden(P.slice(i, j + 1));
    lastKind = kind; building(front, back, kind === 'terrace' ? 'row' : kind, e.cls === 'alley' ? Math.min(4, floors) : m ? floors + 1 : floors, { board: rnd() < 0.09 && kind !== 'work' });
  }
  // A gap in the terrace: railings on a low wall, trees behind.
  function garden(run) {
    const p = simplify(run, 0.06, 8), n = normals(p), m = run[run.length >> 1], b = bin('base', m[0], m[1]), d = bin('detail', m[0], m[1]), y = i => g0(p[i][0], p[i][1]), IRON = C('#1d2628');
    b.sweep(p, n, [[0, -0.6], [0, 0.6], [-0.35, 0.6], [-0.35, -0.6]], y, C('#c4b89e')); for (const h of [0.72, 1.62]) b.sweep(p, n, [[-0.14, h], [-0.14, h + 0.06], [-0.2, h + 0.06], [-0.2, h]], y, IRON);
    for (let i = 0; i < run.length - 1; i++) for (const t of [0, 0.5]) { const x = lerp(run[i][0], run[i + 1][0], t), z = lerp(run[i][1], run[i + 1][1], t), g = g0(x, z); frame(x, g, z, n[0][0], n[0][1]); (i % 6 || t ? d : b).box(-0.025, 0.025, 0.6, i % 6 || t ? 1.8 : 2.1, -0.2, -0.14, IRON, R.plain, 13); }
    for (let i = 3; i < run.length - 2; i += 5) { const a = run[i - 2], c = run[i + 2], l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1, back = rr(3, 5.5), x = run[i][0] + (c[1] - a[1]) / l * back, z = run[i][1] - (c[0] - a[0]) / l * back; if (wallAt(x, z) > 1.6 && !kept(x, z, 1)) tree('broad', x, z, rr(0.7, 1)); }
    for (let i = 0; i < run.length - 5; i += 5) hedge.push([run[i], run[i + 5], run[i], 1]);
  }
  // Taller blocks behind the street fronts, for the skyline.
  function infill() {
    for (let z = -320; z < 670; z += 25) for (let x = -620; x < 640; x += 25) {
      const px = x + rr(-5, 5), pz = z + rr(-5, 5), w = rr(12, 18), dp = rr(11, 15), r = Math.hypot(w, dp) / 2; if (rnd() < 0.5 || wallAt(px, pz) < 16 + r || kept(px, pz, r)) continue;
      const a = (Math.round(rnd() * 3) * Math.PI) / 2 + 0.03, t = [Math.cos(a), Math.sin(a)], q = (u, v) => [px + t[0] * u - t[1] * v, pz + t[1] * u + t[0] * v], [kind, f] = styleAt(px, pz, null);
      if (top[cellAt(px, pz)] > g0(px, pz) + 2) continue; const extra = Math.hypot(px, pz - 60) < 330 ? rr(0, 3.4) | 0 : 0;
      building([q(-w / 2, dp / 2), q(w / 2, dp / 2)], [q(w / 2, -dp / 2), q(-w / 2, -dp / 2)], kind === 'hotel' ? 'lime' : kind, Math.min(10, f + extra), { lite: true, gf: 'arcade' });
    }
  }
  function villa(x, z, nx, nz) {
    const g = Math.max(g0(x, z), g0(x + nx * 5, z + nz * 5)), b = bin('base', x, z), w = rr(4.6, 6.6), d = rr(4, 5), y1 = 6.4, tint = C(pick(PLAST)), slate = C('#e9eef0'), trim = C('#f3ead8'); frame(x, g, z, nx, nz);
    const band = (a0, a1, o0, o1, ax, k) => { for (let f = 0; f < 2; f++) { const r = { ...R.plaster, u0: 0, u1: k / 8 }, h0 = f * 3.2, h1 = h0 + 3.2; b.lq(a0, h0, o0, a1, h0, o1, a1, h1, o1, a0, h1, o0, tint, r); } };
    b.box(-w - 0.1, w + 0.1, -4, 0.1, -d - 0.1, d + 0.1, C('#9b917d'), R.stone, 15); band(-w, w, d, d, 0, 4); band(w, -w, -d, -d, 0, 4); band(-w, -w, -d, d, 0, 3); band(w, w, d, -d, 0, 3);
    const e = 0.5, h = d * 0.85, sl = { ...R.slate, u1: w / 4 }; b.lq(-w - e, y1 - 0.2, d + e, w + e, y1 - 0.2, d + e, w + e - 2.4, y1 + h, 0, -w - e + 2.4, y1 + h, 0, slate, sl); b.lq(w + e, y1 - 0.2, -d - e, -w - e, y1 - 0.2, -d - e, -w - e + 2.4, y1 + h, 0, w + e - 2.4, y1 + h, 0, slate, sl);
    b.lq(-w - e, y1 - 0.2, -d - e, -w - e, y1 - 0.2, d + e, -w - e + 2.4, y1 + h, 0, -w - e + 2.4, y1 + h, 0, slate, sl); b.lq(w + e, y1 - 0.2, d + e, w + e, y1 - 0.2, -d - e, w + e - 2.4, y1 + h, 0, w + e - 2.4, y1 + h, 0, slate, sl);
    b.box(-0.5, 0.5, y1, y1 + h + 1.5, -1.4, -0.4, C('#a86a50')); b.box(-1.5, 1.5, 2.7, 2.95, d, d + 1.6, trim, R.plain, 63); for (const a of [-1.3, 1.3]) b.tube(fx(a, d + 1.4), fz(a, d + 1.4), g, g + 2.7, 0.14, 0.12, 6, trim, R.plain, false); b.lq(-0.6, 0, d + 0.03, 0.6, 0, d + 0.03, 0.6, 2.4, d + 0.03, -0.6, 2.4, d + 0.03, C(pick(['#7a2f26', '#2f5a52', '#2c4757'])), R.door);
    const q = (a, o) => [fx(a, o), fz(a, o)]; stand([q(-w, d), q(w, d), q(w, -d), q(-w, -d)], g + y1 + h * 0.6);
  }

  // ---- Ravelin --------------------------------------------------------------------------------------------------------------
  // The mill town across the bay: tall soot-dark mills round the yard, rows of small houses climbing the hill behind them.
  const inRavelin = (x, z) => x > 1500 && x < 2720 && z > -600 && z < 640;
  const RAMP_MID = { x: 2100, z: 0 }, YARD = MAP.lots.find(l => l.kind === 'yard');
  // What kind of building belongs at a place: [style, floors]. Mills crowd the yard and the water, houses the hill.
  function ravelinAt(x, z) {
    const near = Math.hypot(Math.max(0, Math.abs(x - YARD.x) - YARD.w / 2), Math.max(0, Math.abs(z - YARD.z) - YARD.d / 2)), q = rnd();
    if (near < 60) return q < 0.72 ? ['mill', rr(4, 6.4) | 0] : q < 0.86 ? ['shed', 1] : ['row', 3];
    if (z > 120) return q < 0.34 ? ['mill', rr(3, 5.4) | 0] : q < 0.52 ? ['shed', 1] : q < 0.74 ? ['row', rr(2, 3.7) | 0] : ['terrace', 2];
    return q < 0.72 ? ['terrace', 2] : q < 0.84 ? ['row', rr(2, 3.6) | 0] : q < 0.95 ? ['mill', rr(3, 4.5) | 0] : ['shed', 1];
  }
  const newRow = () => ({ floors: rnd() < 0.72 ? 2 : 3, tint: C(pick(SOOTS)), side: C(pick(['#4f342c', '#432e28', '#5b4034'])), slate: C(pick(['#c3ccd2', '#aeb8c0', '#d2d3cf'])), unit: rnd() * 4 | 0, trim: C('#9b907f') });
  // One house of a row. a, b: front corners from left to right as seen from the street; (nx, nz) faces the street; d: depth.
  function house(a, b, nx, nz, d, row, k, back) {
    const A = [a[0] - nx * d, a[1] - nz * d], Z = [b[0] - nx * d, b[1] - nz * d], cx = (a[0] + Z[0]) / 2, cz = (a[1] + Z[1]) / 2, B0 = bin('base', cx, cz), M = bin('mid', cx, cz), D = bin('detail', cx, cz), gs = [a, b, A, Z].map(p => g0(p[0], p[1]));
    const base = Math.max(gs[0], gs[1]) + 0.15, low = Math.min(...gs) - 0.8, GH = 3.3, UH = 2.95, T = base + GH + (row.floors - 1) * UH, l = Math.hypot(b[0] - a[0], b[1] - a[1]), u = ((row.unit + k) % 4) / 4, s = { u0: u, u1: u + 0.25 }, up = d * 0.4, gb = { ...R.blank, u0: 0, u1: 0.35 };
    const wall = (p, q, y0, y1, r, c) => B0.quad(p[0], y0, p[1], q[0], y0, q[1], q[0], y1, q[1], p[0], y1, p[1], c, r);
    wall(a, b, Math.min(gs[0], gs[1]) - 0.5, base, { ...R.stone, u0: 0, u1: l / 13 }, C('#6f665b')); wall(a, b, base, base + GH, { ...R.terrG, ...s }, row.tint); for (let f = 1; f < row.floors; f++) wall(a, b, base + GH + (f - 1) * UH, base + GH + f * UH, { ...R.terr, ...s }, row.tint);
    const ups = [[low, base + GH, R.blank, row.side]]; for (let f = 1; f < row.floors; f++) ups.push([base + GH + (f - 1) * UH, base + GH + f * UH, R.terr, row.tint]);
    for (const [p, q, rear] of [[b, Z], [Z, A, 1], [A, a]]) { const w = Math.hypot(q[0] - p[0], q[1] - p[1]); sides.push({ a: p, c: q, l: w, u0: u, u1: rear ? u + 0.25 : u + w / 25.6, parts: rear ? ups : [[low, T, R.blank, row.side]], b: B0, base, T, UH, plain: false, side: row.side, trim: row.trim }); }
    // Slates, gables standing a little proud, a shared stack with its row of pots.
    const e = 0.32, P = (p, o, y) => [p[0] + nx * o, y, p[1] + nz * o], ra = P(a, -d / 2, T + up), rb = P(b, -d / 2, T + up), sl = { ...R.slate, u0: 0, u1: l / 9 }; B0.quad(...P(a, e, T - 0.14), ...P(b, e, T - 0.14), ...rb, ...ra, row.slate, sl); B0.quad(...P(Z, -e, T - 0.14), ...P(A, -e, T - 0.14), ...ra, ...rb, row.slate, sl);
    B0.quad(...P(b, 0, T - 0.1), ...P(Z, 0, T - 0.1), ...rb, ...rb, row.side, gb); B0.quad(...P(A, 0, T - 0.1), ...P(a, 0, T - 0.1), ...ra, ...ra, row.side, gb);
    M.bar(...P(b, e, T), ...rb, 0.3, row.trim); M.bar(...rb, ...P(Z, -e, T), 0.3, row.trim); frame(a[0], base, a[1], nx, nz); M.box(0, l, T - base - 0.32, T - base - 0.06, 0, 0.2, row.trim, R.plain, 49);
    B0.box(l - 0.42, l + 0.42, T - base + up - 1.4, T - base + up + 1.5, -d / 2 - 1, -d / 2 + 1, row.side, R.plain, 31); M.box(l - 0.5, l + 0.5, T - base + up + 1.2, T - base + up + 1.36, -d / 2 - 1.08, -d / 2 + 1.08, row.trim); if (!back) for (let q = -1; q < 2; q++) D.tube(fx(l, -d / 2 + q * 0.62), fz(l, -d / 2 + q * 0.62), T + up + 1.5, T + up + 2.2, 0.19, 0.15, 5, C('#9a5136'));
    if (!back) D.box(l * 0.22 - 0.8, l * 0.22 + 0.8, -0.3, 0.02, 0, 0.5, C('#a79d8c')); if (!back) D.box(-0.06, 0.06, 0, T - base, 0.02, 0.14, C('#23282a'), R.plain, 13);
    stand([a, b, Z, A], T + up * 0.55);
  }
  // Mills hoist their bales up the front: a door on every floor and a timber cabin over the top one.
  function hoist(M, d, a, floors, UH, ht) {
    const WOODS = C('#6d5a48'), IRON = C('#1f2526'), col = C(pick(['#5c2a20', '#2c463f', '#38434a'])); for (let f = 1; f < floors; f++) { const h = 4 + (f - 1) * UH; M.box(a - 1.05, a + 1.05, h + 0.1, h + 2.9, 0, 0.1, col, R.wood, 29); d.box(a - 1.3, a + 1.3, h - 0.06, h + 0.08, 0, 1, IRON, R.plain, 63); }
    M.box(a - 1.6, a + 1.6, ht - 2.7, ht + 1.1, 0.1, 2.5, WOODS, R.wood, 63); M.lq(a - 1.85, ht + 0.95, 2.75, a, ht + 2.5, 2.75, a, ht + 2.5, -0.6, a - 1.85, ht + 0.95, -0.6, C('#c3ccd2'), R.slate); M.lq(a, ht + 2.5, 2.75, a + 1.85, ht + 0.95, 2.75, a + 1.85, ht + 0.95, -0.6, a, ht + 2.5, -0.6, C('#c3ccd2'), R.slate); M.lq(a - 1.6, ht + 1.1, 2.5, a + 1.6, ht + 1.1, 2.5, a, ht + 2.45, 2.5, a, ht + 2.45, 2.5, WOODS, R.plain);
    M.box(a - 0.45, a + 0.45, ht - 1.5, ht - 0.4, 2.5, 2.54, C('#ffffff'), R.lampW, 1); d.bar(fx(a, 1.7), F.y + ht - 2.7, fz(a, 1.7), fx(a, 1.7), F.y + ht - 7, fz(a, 1.7), 0.08, IRON); d.box(a - 0.6, a + 0.6, ht - 8, ht - 7, 1.2, 2.2, C('#b5a688'), R.plain, 63);
  }
  // A square stair tower with a slate cap, on the corners of the mills.
  function stairTower(b, P, N, base, T) {
    const i = P.length >> 1, s = 2.7, x = P[i][0] - N[i][0] * (s + 0.4), z = P[i][1] - N[i][1] * (s + 0.4), h = T - base + 6.5, n = Math.ceil(h / 4), l = Math.hypot(N[i][0], N[i][1]) || 1, c = C('#c9b3a8'); frame(x, base, z, N[i][0] / l, N[i][1] / l);
    for (let k = 0; k < n; k++) b.box(-s, s, k * h / n, (k + 1) * h / n, -s, s, c, { ...R.millw, u0: 0, u1: 0.25 }, 15); b.box(-s - 0.35, s + 0.35, h, h + 0.6, -s - 0.35, s + 0.35, C('#8f8577'), R.plain, 63); for (const [ax, ao, bx, bo] of [[-s, s, s, s], [s, s, s, -s], [s, -s, -s, -s], [-s, -s, -s, s]]) b.lq(ax * 1.1, h + 0.6, ao * 1.1, bx * 1.1, h + 0.6, bo * 1.1, 0, h + 6, 0, 0, h + 6, 0, C('#b9c3c9'), R.slate); b.bar(x, base + h + 5.8, z, x, base + h + 8.6, z, 0.12, C('#1f2526')); disc(x, z, s, base + h + 2);
  }
  function chimney(x, z, h, r = 2.3) {
    const y = g0(x, z), b = bin('base', x, z), c = C(pick(['#7a5146', '#6d473c', '#845a4b'])), w = r + 0.9; frame(x, y, z, 0, 1); b.box(-w, w, -2, 5, -w, w, C('#7a4a3d'), { ...R.blank, u0: 0, u1: 0.2 }, 31);
    b.lathe(x, y + 5, z, [[r, 0], [r * 0.62, h - 8]], 10, c, { ...R.blank, u0: 0, u1: 0.5 }); b.lathe(x, y + h - 3, z, [[r * 0.62, 0], [r * 0.84, 0.8], [r * 0.84, 2], [r * 0.7, 2.2], [r * 0.66, 3], [r * 0.4, 3.02]], 10, C('#4a322c')); b.lathe(x, y + h - 8.4, z, [[r * 0.67, 0], [r * 0.67, 1.1]], 10, C('#c9bda6')); disc(x, z, r, y + h);
  }
  // Behind the street fronts: rows of houses facing the water one above another, a few mills with their chimneys, allotments between.
  function backlands() {
    const clearRow = (x, z, w, d) => { for (let i = 0; i <= 4; i++) for (const o of [2, -d - 2]) { const px = x + w * i / 4, pz = z + o; if (wallAt(px, pz) < 17 || kept(px, pz, 4) || top[cellAt(px, pz)] > g0(px, pz) + 1.2) return false; } return true; };
    for (const [x, z] of [[1985, 160], [2275, 395], [2520, 120], [1760, 140], [1990, 400], [2275, -140], [1700, -240]]) {
      const w = 38, d = 15; if (!clearRow(x - w / 2 - 4, z + d / 2, w + 12, d)) continue; const f = rr(4, 6.3) | 0;
      building([[x - w / 2, z + d / 2], [x + w / 2, z + d / 2]], [[x + w / 2, z - d / 2], [x - w / 2, z - d / 2]], 'mill', f, { lite: true, roof: 'saw2' }); chimney(x + w / 2 + 5, z - 2, rr(36, 50)); }
    for (let z = 430; z > -520; z -= 31) for (let x = 1640 + rr(0, 10); x < 2660;) {
      const n = rr(4, 9.9) | 0, w = n * 6; if (rnd() < 0.16 || !clearRow(x, z, w, 9)) { x += 13; continue; }
      const row = newRow(); for (let k = 0; k < n; k++) house([x + k * 6, z], [x + k * 6 + 6, z], 0, 1, 9, row, k, true); x += w + rr(5, 16); }
    for (let z = 520; z > -540; z -= 17) for (let x = 1610; x < 2700; x += 22) { const px = x + rr(-3, 3), pz = z + rr(-2, 2), d = wallAt(px, pz); if (d < 11 || d > 60 || rnd() < 0.55 || World.isSea(px, pz) || kept(px, pz, 6) || [[-6, -5], [6, -5], [6, 5], [-6, 5], [0, 0]].some(([a, o]) => wallAt(px + a, pz + o) < 5 || top[cellAt(px + a, pz + o)] > g0(px + a, pz + o) + 0.8)) continue; allotment(px, pz); }
  }
  // Four beds, a shed and a row of bean poles.
  function allotment(x, z) {
    const b = bin('mid', x, z), at = (a, o, h) => [x + a, g0(x + a, z + o) + h, z + o], flat = (a0, a1, o0, o1, h, c) => b.quad(...at(a0, o1, h), ...at(a1, o1, h), ...at(a1, o0, h), ...at(a0, o0, h), c);
    flat(-7, 7, -5.4, 5.4, 0.05, C('#5b543c')); for (let k = 0; k < 4; k++) { const a = -6.4 + k * 3.3; flat(a, a + 2.5, -4.8, 3.2, 0.1, C('#3f2f24')); for (let q = 0; q < 3; q++) { const c = C(['#5d7236', '#7a8a3e', '#4a6634', '#8a7a3a'][(k + q + (x | 0)) & 3]), m = a + 0.45 + q * 0.8, p = [at(m - 0.24, -4.6, 0.1), at(m + 0.24, -4.6, 0.1), at(m, -4.6, 0.5)], s = [at(m - 0.24, 3, 0.1), at(m + 0.24, 3, 0.1), at(m, 3, 0.5)]; b.quad(...s[0], ...p[0], ...p[2], ...s[2], c); b.quad(...p[1], ...s[1], ...s[2], ...p[2], c); } }
    frame(x + 5.6, g0(x + 5.6, z - 3.4), z - 3.4, 0, 1); const c = C(pick(['#3f5a52', '#7a4a34', '#5a6a72', '#8a7a5a'])); b.box(-1.2, 1.2, -0.4, 2, -1, 1, c, R.wood, 15); b.lq(-1.4, 1.9, 1.2, 1.4, 1.9, 1.2, 1.4, 2.6, -1.2, -1.4, 2.6, -1.2, C('#3a3f40'), R.plain); b.lq(1.2, 2, 1, 1.2, 2, -1, 1.2, 2.55, -1, 1.2, 2.55, -1, c); b.lq(-1.2, 2, -1, -1.2, 2, 1, -1.2, 2.55, -1, -1.2, 2.55, -1, c);
    const d = bin('detail', x, z); for (let k = 0; k < 5; k++) { const p = at(-6 + k * 1.1, 4.4, 0), q = at(-6 + k * 1.1, 5.2, 0); d.bar(...p, p[0], p[1] + 2, p[2] + 0.4, 0.05, C('#a08a60')); d.bar(...q, p[0], p[1] + 2, p[2] + 0.4, 0.05, C('#a08a60')); }
  }
  // Covered ways between mills, wall to wall over the street, wherever both sides stand tall enough.
  function skyways() {
    const W = 15.3; for (const key of ['T1-T2', 'R2-T2', 'U1-U2', 'R3-T3', 'T3-R4', 'T1-U1', 'V1-V2', 'U2-V2']) {
      const e = World.edgeOf(key); for (let s = 60; s < e.len - 60; s += 4) {
        const c = World.at(e, s), t = [-1, 1].map(k => { const p = World.at(e, s, k * (W + 3)); return top[cellAt(p.x, p.z)] - c.y; }); if (Math.min(...t) < 13.5) continue;
        const b = bin('base', c.x, c.z), m = bin('mid', c.x, c.z), y0 = 8.6, y1 = 12; frame(c.x, c.y, c.z, c.tx, c.tz); b.box(-W - 0.3, W + 0.3, y0, y1, -1.7, 1.7, C('#7d6f66'), { ...R.corr, u1: R.corr.u1 }, 35); for (const o of [-1.74, 1.74]) for (let k = -3; k <= 3; k++) { const a = k * 4.1; if (o > 0) m.lq(a - 1.1, y0 + 1.2, o, a + 1.1, y0 + 1.2, o, a + 1.1, y0 + 2.5, o, a - 1.1, y0 + 2.5, o, C('#ffffff'), R.lampW); else m.lq(a + 1.1, y0 + 1.2, o, a - 1.1, y0 + 1.2, o, a - 1.1, y0 + 2.5, o, a + 1.1, y0 + 2.5, o, C('#ffffff'), R.lampW); }
        b.lq(-W, y1, 2, W, y1, 2, W, y1 + 1.5, 0, -W, y1 + 1.5, 0, C('#b9c3c9'), { ...R.slate, u1: 3 }); b.lq(W, y1, -2, -W, y1, -2, -W, y1 + 1.5, 0, W, y1 + 1.5, 0, C('#b9c3c9'), { ...R.slate, u1: 3 });
        for (const o of [-1.7, 1.7]) { b.box(-W, W, y0 - 0.5, y0, o - 0.16, o + 0.16, C('#23292b'), R.plain, 63); for (const k of [-1, 1]) m.bar(fx(k * W, o), F.y + y0 - 4, fz(k * W, o), fx(k * (W - 4), o), F.y + y0 - 0.4, fz(k * (W - 4), o), 0.24, C('#23292b')); }
        break; } }
  }
  // The rampart: town wall 2.8 m high, opened every few seconds of driving to let the view in. Bastions stand behind it.
  function rampart(run) {
    const STONE = C('#a2968a'), DARK = C('#7c7269'), CAP = C('#bdb1a2'), st = R.stone, part = (a, z, h) => { const q = run.slice(a, Math.min(run.length, z + 1)); if (q.length < 2) return; const p = simplify(q, 0.05, 9), n = normals(p), m = q[q.length >> 1], b = bin('base', m[0], m[1]), y = i => g0(p[i][0], p[i][1]), tile = (o, y0, y1, c) => { const k = Math.max(1, Math.round(Math.abs(y1 - y0) / 1.5)); for (let i = 0; i < k; i++) b.sweep(p, n, [[o, lerp(y0, y1, i / k)], [o, lerp(y0, y1, (i + 1) / k)]], y, c, st, 13); };
      tile(0, -0.5, h, STONE); b.sweep(p, n, [[0, h], [0.12, h + 0.02], [0.12, h + 0.26], [-0.95, h + 0.3], [-0.95, h]], y, CAP); tile(-0.85, h, -4.5, DARK); b.sweep(p, n, [[0, 0.02], [0.05, 0.02], [0.05, 0.3], [0, 0.34]], y, DARK);
      if (h > 2) for (const [i, s] of [[0, 1], [p.length - 1, -1]]) { const t = p[i], w = p[i + s], l = Math.hypot(w[0] - t[0], w[1] - t[1]) || 1; frame(t[0], g0(t[0], t[1]), t[1], n[i][0], n[i][1]); b.box(-0.55, 0.55, 0, h + 0.75, -1.1, 0.16, CAP, { ...st, u0: 0, u1: 0.1 }, 31); bin('mid', t[0], t[1]).box(-0.16, 0.16, h - 0.9, h - 0.45, 0.16, 0.3, C('#ffffff'), R.lampW); } };
    part(0, 26, 2.7); part(26, 48, 0.86);
  }
  function bastion(x, z) { const y = g0(x, z), b = bin('base', x, z), c = C('#a2968a'); for (let k = -4; k < 4; k++) b.lathe(x, y + k * 1.5, z, [[5.2 - k * 0.09, 0], [5.11 - k * 0.09, 1.5]], 14, c, { ...R.stone, u0: 0, u1: 2.4 }); b.lathe(x, y + 6, z, [[4.8, 0], [5.3, 0.3], [5.3, 1.5], [4.6, 1.5], [4.6, 0.5], [0, 0.52]], 14, C('#b3a798')); b.bar(x, y + 6.5, z, x, y + 13, z, 0.16, C('#2b3638')); b.quad(x, y + 11, z, x + 3, y + 11.3, z - 0.6, x + 3, y + 12.8, z - 0.6, x, y + 12.9, z, C('#8f2f22')); b.quad(x + 3, y + 11.3, z - 0.6, x, y + 11, z, x, y + 12.9, z, x + 3, y + 12.8, z - 0.6, C('#8f2f22')); disc(x, z, 5, y + 7); }

  // ---- Halden Bridge ----------------------------------------------------------------------------------------------------------
  // The wheels think there is an embankment under it. Between the abutments no ground is drawn: the deck is a mesh of its own.
  const HB = ['S6-X1', 'X1-R1'].map(World.edgeOf), HL = HB[0].len + HB[1].len, SPAN = [108, HL - 104], TOWERS = [SPAN[0] + 94, SPAN[1] - 94];
  const onBridge = (s, l, o) => (s < HB[0].len ? World.at(HB[0], s, l, o) : World.at(HB[1], s - HB[0].len, l, o));
  // Metres along the bridge and to its side, or null when nowhere near.
  function bridgeAt(x, z) { if (x < 1100 || x > 1720 || z < 440 || z > 680) return null; const q = World.nearest(x, z, e => e === HB[0] || e === HB[1]); return { s: q.s + (q.e === HB[1] ? HB[0].len : 0), l: q.lat }; }
  const overWater = (x, z, m = 40) => { const q = bridgeAt(x, z); return !!q && q.s > SPAN[0] && q.s < SPAN[1] && Math.abs(q.l) < m; };
  function deckTop() { for (let s = SPAN[0]; s < SPAN[1]; s += 1.5) for (let l = -16.5; l <= 16.5; l += 1.5) { const p = onBridge(s, l); top[cellAt(p.x, p.z)] = g0(p.x, p.z); } }
  function buildDeck(mat) {
    const g = new THREE.BufferGeometry(), P = [], N = [], K4 = [], I = [], OS = [-18.6, -14, -9, -4.5, 0, 4.5, 9, 14, 18.6], n = Math.round((SPAN[1] - SPAN[0] + 10) / 5), c = C('#5a5e5e'); for (let i = 0; i <= n; i++) for (const o of OS) { const p = onBridge(lerp(SPAN[0] - 5, SPAN[1] + 5, i / n), o); P.push(p.x, g0(p.x, p.z), p.z); N.push(0, 127, 0, 0); K4.push(...c, 0); }
    for (let i = 0; i < n; i++) for (let k = 0; k < OS.length - 1; k++) { const a = i * OS.length + k, b = a + OS.length; I.push(a, a + 1, b, b, a + 1, b + 1); }
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(N), 4, true)); g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(K4), 4, true)); g.setIndex(I); g.computeBoundingSphere(); const m = new THREE.Mesh(g, mat); m.receiveShadow = true; m.matrixAutoUpdate = false; m.name = 'ground'; scene.add(m); const q = onBridge(HL / 2, 0); extras.push({ m, x: q.x, z: q.z, r: 240 });
  }
  function buildBridge(mat) {
    const RED = C('#5c7f76'), DEEP = C('#3c5852'), PALE = C('#c9bcab'), STONE = C('#a89c8e'), DARK = C('#2b3234'), CABLE = C('#c7bfb2'), W = 16.5, OUT = W + 3.2, mid = onBridge(HL / 2, 0), P = (s, l, d) => { const p = onBridge(s, l), c = onBridge(s, 0); return [p.x, g0(c.x, c.z) + d, p.z]; };
    landmark(mid.x, mid.z, 240, b => {
      const pts = Math.round((SPAN[1] - SPAN[0]) / 8), at = i => lerp(SPAN[0], SPAN[1], i / pts), deckY = s => P(s, 0, 0)[1], TOP = 46, crown = deckY(TOWERS[0]) + TOP, saddle = deckY(TOWERS[1]) + TOP, low = deckY(HL / 2) + 4.6;
      // Height of the main cable: a parabola in the middle, a slack line down to the abutments.
      const cable = s => { if (s < TOWERS[0]) { const f = (s - SPAN[0] + 6) / (TOWERS[0] - SPAN[0] + 6); return lerp(deckY(SPAN[0]) + 1, crown, f) - Math.sin(f * Math.PI) * 5; } if (s > TOWERS[1]) { const f = (SPAN[1] + 6 - s) / (SPAN[1] + 6 - TOWERS[1]); return lerp(deckY(SPAN[1]) + 1, saddle, f) - Math.sin(f * Math.PI) * 5; } const f = (s - TOWERS[0]) / (TOWERS[1] - TOWERS[0]), u = 2 * f - 1; return low + (lerp(crown, saddle, f) - low) * u * u; };
      for (const k of [-1, 1]) for (let i = 0; i < pts; i++) {
        const s = at(i), t = at(i + 1), a = P(s, k * OUT, 0), z = P(t, k * OUT, 0), h = (p, d) => [p[0], p[1] + d, p[2]]; b.bar(a[0], cable(s), a[2], z[0], cable(t), z[2], 0.62, CABLE); if (i && cable(s) - a[1] > 2.4) { b.bar(a[0], cable(s), a[2], ...h(a, 0.2), 0.15, CABLE); if (i % 3 === 0) halos.push([a[0], cable(s) + 0.4, a[2], 1.5]); }
        // Stiffening truss, hung below the road so the sides stay open.
        b.bar(...h(a, -0.25), ...h(z, -0.25), 0.7, RED); b.bar(...h(a, -4), ...h(z, -4), 0.6, RED); b.bar(...h(a, -4), ...h(a, -0.3), 0.36, DEEP); b.bar(...h(a, i % 2 ? -0.4 : -4), ...h(z, i % 2 ? -4 : -0.4), 0.36, RED);
        if (k > 0) { const e = P(s, -OUT, 0), f = P(t, -OUT, 0); b.bar(...h(a, -3.9), ...h(e, -3.9), 0.4, DEEP); b.quad(...h(e, -0.7), ...h(f, -0.7), ...h(z, -0.7), ...h(a, -0.7), DARK); b.bar(...h(i % 2 ? a : e, -3.9), ...h(i % 2 ? f : z, -3.9), 0.24, DEEP); } }
      for (const s of TOWERS) {
        const c = onBridge(s, 0), y = deckY(s), top0 = y + TOP; for (const k of [-1, 1]) {
          const q = onBridge(s, k * (W + 3.9)); frame(q.x, 0, q.z, c.tx, c.tz); b.box(-3.6, 3.6, -6, 3, -7, 7, STONE, { ...R.stone, u0: 0, u1: 0.6 }, 15); b.box(-4, 4, 3, 3.8, -7.4, 7.4, PALE, R.plain, 63); const n = Math.round((top0 - 3.8) / 3); for (let i = 0; i < n; i++) { const f = i / n, w = lerp(2.5, 1.9, f), d = lerp(3.6, 2.5, f), h0 = lerp(3.8, top0, f), h1 = lerp(3.8, top0, (i + 1) / n); b.box(-w, w, h0, h1, -d, d, i % 6 === 5 ? PALE : STONE, { ...R.stone, u0: i * 0.13, u1: i * 0.13 + 0.36 }, 15); }
          b.box(-2.5, 2.5, top0, top0 + 1, -3.1, 3.1, PALE, R.plain, 63); b.box(-1.7, 1.7, top0 + 1, top0 + 2.6, -2.2, 2.2, PALE); for (const [ax, ao, bx, bo] of [[-2, 2.5, 2, 2.5], [2, 2.5, 2, -2.5], [2, -2.5, -2, -2.5], [-2, -2.5, -2, 2.5]]) b.lq(ax, top0 + 2.6, ao, bx, top0 + 2.6, bo, 0, top0 + 6, 0, 0, top0 + 6, 0, C('#ffffff'), R.copper); b.box(-0.35, 0.35, top0 + 6, top0 + 6.9, -0.35, 0.35, C('#ffffff'), R.lampR, 63); b.box(-0.6, 0.6, y - 0.3 + 5.4, y + 6.9, 3.4, 3.7, C('#ffffff'), R.lampW, 63); }
        // Riveted cross girders: one under the road, two over it with braces between.
        frame(c.x, 0, c.z, c.tx, c.tz); b.box(-W - 2, W + 2, y - 6, y - 4.2, -1.4, 1.4, DEEP, R.rivet, 63); for (const [h, t] of [[17, 2.6], [TOP - 6, 3.4]]) { b.box(-W - 2, W + 2, y + h, y + h + t, -1.1, 1.1, RED, { ...R.rivet, u1: R.rivet.u1 }, 63); for (const k of [-1, 1]) b.bar(fx(k * (W + 1.8), 0), y + h - 4.5, fz(k * (W + 1.8), 0), fx(k * (W - 5), 0), y + h + 0.2, fz(k * (W - 5), 0), 0.8, RED); }
        for (const k of [-1, 1]) b.bar(fx(k * (W + 1.6), 0), y + 20, fz(k * (W + 1.6), 0), fx(-k * (W + 1.6), 0), y + TOP - 6, fz(-k * (W + 1.6), 0), 0.75, RED);
      }
      // Abutments: dressed stone where the land stops, with a pedestal for each cable.
      for (const [s, d] of [[SPAN[0], 1], [SPAN[1], -1]]) { const E = s + d * 4.5; for (let o = -40; o < 40; o += 4) { const u = (q, l, y) => { const p = onBridge(q, l); return [p.x, y, p.z]; }, g = l => { const p = onBridge(s - d * 3, l); return g0(p.x, p.z) - (Math.abs(l) < W + 0.5 ? 0.7 : -0.12); }, h0 = g(o), h1 = g(o + 4), face = (a, c, y0, z0, y1, z1, col) => (d > 0 ? b.quad(...u(E, c, z0), ...u(E, a, y0), ...u(E, a, y1), ...u(E, c, z1), col, { ...R.stone, u0: o / 13, u1: (o + 4) / 13 }) : b.quad(...u(E, a, y0), ...u(E, c, z0), ...u(E, c, z1), ...u(E, a, y1), col, { ...R.stone, u0: o / 13, u1: (o + 4) / 13 })); if (Math.max(h0, h1) < -2) continue; for (let i = 0; i < 9; i++) { if (h0 - i * 2 < -1) break; face(o, o + 4, h0 - i * 2 - 2, h1 - i * 2 - 2, h0 - i * 2, h1 - i * 2, STONE); } if (d > 0) b.quad(...u(s - 5, o + 4, h1), ...u(s - 5, o, h0), ...u(E, o, h0), ...u(E, o + 4, h1), PALE); else b.quad(...u(s + 5, o, h0), ...u(s + 5, o + 4, h1), ...u(E, o + 4, h1), ...u(E, o, h0), PALE); }
        for (const k of [-1, 1]) { const q = onBridge(s, k * (W + 2.4)), c = onBridge(s, 0), y = g0(c.x, c.z); frame(q.x, y, q.z, c.tx, c.tz); b.box(-1.6, 1.6, -5, 3.2, -4, 4, STONE, { ...R.stone, u0: 0, u1: 0.4 }, 31); b.box(-1.9, 1.9, 3.2, 3.9, -4.3, 4.3, PALE, R.plain, 63); b.box(-0.5, 0.5, 3.9, 5, -0.5, 0.5, C('#ffffff'), R.lampW, 31); halos.push([q.x, y + 4.5, q.z, 3]); } }
    }, mat);
    for (const s of TOWERS) for (const k of [-1, 1]) { const q = onBridge(s, k * (W + 3.9)); disc(q.x, q.z, 3, P(s, 0, 0)[1] + TOP2); }
  }
  const TOP2 = 46;

  // ---- evening lights: a glow round every lamp, one draw for the whole city ----------------------------------------------------
  const halos = [], pools = [];                           // [x, y, z, size]; [x, z, strength]
  function buildHalos() {
    const q = new THREE.InstancedBufferGeometry(); q.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3)); q.setIndex([0, 1, 2, 0, 2, 3]); q.setAttribute('lamp', new THREE.InstancedBufferAttribute(new Float32Array(halos.flat()), 4)); q.instanceCount = halos.length;
    const m = new THREE.Mesh(q, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexShader: `attribute vec4 lamp; varying vec2 p; varying float k;
      void main(){ vec4 v = viewMatrix * vec4(lamp.xyz, 1.); float d = length(v.xyz); k = smoothstep(2., 12., d) * exp(-d * d * 1.1e-6); v.xy += position.xy * lamp.w * (1. + d * .004); v.xyz *= 1. - .6 / d; p = position.xy; gl_Position = d > 1400. ? vec4(2., 2., 2., 1.) : projectionMatrix * v; }`, fragmentShader: `varying vec2 p; varying float k;
      void main(){ float r = length(p), a = pow(max(0., 1. - r), 2.6) * .5 + exp(-r * r * 60.) * .9; gl_FragColor = vec4(vec3(1., .56, .2) * a * k, 1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }` })); m.frustumCulled = false; m.renderOrder = 5; m.name = 'halo'; m.matrixAutoUpdate = false; scene.add(m);
  }

  // ---- marker bays, garages, and the dressing of a closed circuit ------------------------------------------------------------------
  let markers = [], dressing = [], cityM, paintM;
  const mesh = (b, mat, name, shadow) => { const m = new THREE.Mesh(b.geometry(), mat); m.name = name; m.matrixAutoUpdate = false; m.receiveShadow = true; m.castShadow = !!shadow; scene.add(m); return m; };
  // A patch of paint on the ground: along (tx, tz) from a0 to a1, sideways from l0 to l1 (to the right), read by somebody driving along (tx, tz).
  function paint(b, o, a0, a1, l0, l1, c, r = R.plain, lift = 0.05) {
    const n = Math.max(1, Math.round((a1 - a0) / 2.5)), k = Math.max(1, Math.round((l1 - l0) / 3)), at = (a, l) => { const x = o.x + o.tx * a - o.tz * l, z = o.z + o.tz * a + o.tx * l; return [x, g0(x, z) + lift, z]; };
    for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) { const a = lerp(a0, a1, i / n), z = lerp(a0, a1, (i + 1) / n), p = lerp(l0, l1, j / k), q = lerp(l0, l1, (j + 1) / k); b.quad(...at(a, p), ...at(a, q), ...at(z, q), ...at(z, p), c, { u0: lerp(r.u0, r.u1, j / k), u1: lerp(r.u0, r.u1, (j + 1) / k), v0: lerp(r.v0, r.v1, i / n), v1: lerp(r.v0, r.v1, (i + 1) / n) }); }
  }
  const bay = s => { const q = World.nearest(s.x, s.z), side = q.lat > 0 ? 1 : -1; return { e: q.e, s: q.s, side, W: q.e.half + q.e.verge, o: { x: s.x, z: s.z, tx: Math.sin(s.yaw), tz: Math.cos(s.yaw) } }; };
  function buildMarkers() {
    const up = new Batch(), flat = new Batch(), white = C('#ffffff'), INK = { circuit: C('#ffc400'), garage: C('#f4efe6'), event: C('#d8321f') }, DARK = C('#14171a');
    for (const s of World.spots) {
      const { o, W, e, s: at } = bay(s), k = INK[s.kind], near = W > 16 ? -2.2 : -1.6, far = 2.7;
      paint(flat, o, -6, 6, near, far, DARK, R.plain, 0.045); for (const l of [near, far - 0.28]) paint(flat, o, -6, 6, l, l + 0.28, k, R.plain, 0.055); for (const a of [-6, 5.72]) paint(flat, o, a, a + 0.28, near, far, k, R.plain, 0.055);
      const c = (near + far) / 2; paint(flat, o, 0.4, 4.4, c - 2, c + 2, white, R['pad-' + s.kind], 0.06); paint(flat, o, -1.6, 0, c - 2, c + 2, white, R['word-' + s.kind], 0.06); for (let i = 0; i < 3; i++) paint(flat, o, -5.2 + i * 1.1, -4.7 + i * 1.1, c - 1.7, c + 1.7, k, R.plain, 0.06);
      // The tall sign stands on the wall line and hangs over the pavement, so it is seen end on from both directions.
      const px = o.x - o.tz * 3.2, pz = o.z + o.tx * 3.2, y = g0(px, pz); frame(px, y, pz, -o.tx, -o.tz); up.box(-0.11, 0.11, 0, 11.2, -0.11, 0.11, DARK); const a0 = -2.35, a1 = -0.15, r = R['blade-' + s.kind];   // a runs to the right as the driver sees it
      up.lq(a0, 3.2, 0.09, a1, 3.2, 0.09, a1, 11.2, 0.09, a0, 11.2, 0.09, white, r); up.lq(a1, 3.2, -0.09, a0, 3.2, -0.09, a0, 11.2, -0.09, a1, 11.2, -0.09, white, r); up.box(a0 - 0.04, a1 + 0.04, 3.15, 11.25, -0.085, 0.085, k, R.plain, 60); up.box(-0.5, 0.5, 0, 0.9, -0.3, 0.05, k, R.chev, 0);
      halos.push([px, y + 11.6, pz, 2.4]); }
    markers = [mesh(up, cityM.far, 'marker', true), mesh(flat, paintM, 'markpaint')];
  }
  // A workshop behind a garage bay. In a built-up street plots() makes room; elsewhere it stands on its own ground, or on the beach.
  const GARAGES = World.spots.filter(s => s.kind === 'garage').map(s => { const b = bay(s), p = World.at(b.e, b.s, b.side * b.W); return { ...b, x: p.x, z: p.z }; });
  const garageBy = (x, z, r) => GARAGES.find(g => Math.hypot(g.x - x, g.z - z) < r);
  function buildGarages() {
    for (const g of GARAGES) { if (TOWN.has(g.e.id)) continue; const p = (a, l) => { const q = World.at(g.e, g.s - g.side * a, g.side * (g.W + l)); return [q.x, q.z]; }; building([p(-12.8, 0.3), p(12.8, 0.3)], [p(12.8, 14), p(-12.8, 14)], 'work', 2, { roof: 'saw2' }); }
  }

  // Where the wall of the closed circuit is, from a point on the loop sideways. Returns metres.
  const reach = (o, l) => { let d = 6; while (d < 40 && World.sdf(o.x - o.tz * l * d, o.z + o.tx * l * d) < -0.15) d += 0.5; return d; };
  const loopAt = s => { const g = Rules.onLoop(World.circuit.loop, s, 0); return { x: g.x, z: g.z, tx: Math.sin(g.yaw), tz: Math.cos(g.yaw) }; };
  function undress() { for (const m of dressing) { scene.remove(m); m.geometry.dispose(); } dressing = []; }
  // Built once when a circuit closes, as two meshes: everything that stands, and everything painted.
  function dress() {
    const up = new Batch(8192), flat = new Batch(4096), white = C('#ffffff'), CONC = C('#a8a59b'), TYRE = C('#1b1d1e'), IRON = C('#3a4446'), L = World.circuit.loop, line = Rules.line(L);
    for (const s of World.shut) {
      const h = Math.abs(Math.round(s.x * 7 + s.z * 13)), w = s.w / 2 + 0.12, j = (h % 3) * 0.05, sn = Math.sin(s.yaw), cs = Math.cos(s.yaw), out = clamp(Math.max(...[-1, 1].map(q => -World.sdf(s.x + cs * w * q, s.z - sn * w * q))) - 0.05, 0, 0.8);   // set back where its straight ends would stand in the road
      frame(s.x + sn * out, s.y, s.z + cs * out, -sn, -cs); const kind = h % 6;
      if (kind === 0) for (let k = 0; k < 4; k++) { const a = -w + (k + 0.5) * w / 2; up.lathe(fx(a, -0.55), F.y, fz(a, -0.55), [[0.44, 0], [0.5, 0.1], [0.5, 0.75]], 6, TYRE); up.lathe(fx(a, -0.55), F.y + 0.75, fz(a, -0.55), [[0.5, 0], [0.5, 0.3], [0.44, 0.4], [0.2, 0.4]], 6, k % 2 ? C('#d8321f') : white); }
      else { up.lq(-w, 0, 0.02 - j, w, 0, 0.02 - j, w, 0.3, -0.06 - j, -w, 0.3, -0.06 - j, CONC); up.lq(-w, 0.3, -0.06 - j, w, 0.3, -0.06 - j, w, 0.95, -0.24 - j, -w, 0.95, -0.24 - j, CONC); up.box(-w, w, 0.95, 1, -0.5 - j, -0.24 - j, CONC, R.plain, 16); up.lq(w, 0, -0.75, -w, 0, -0.75, -w, 1, -0.5 - j, w, 1, -0.5 - j, CONC); for (const q of [-1, 1]) up.lq(q * w, 0, q > 0 ? 0 : -0.75, q * w, 0, q > 0 ? -0.75 : 0, q * w, 1, q > 0 ? -0.5 : -0.24, q * w, 1, q > 0 ? -0.24 : -0.5, CONC); }
      if (kind < 4) { up.box(-w + 0.06, w - 0.06, 1.05, 1.95, -0.4 - j, -0.32 - j, white, R.shutR, 1); up.box(-w + 0.06, w - 0.06, 1.05, 1.95, -0.4 - j, -0.33 - j, IRON, R.plain, 16); }
      else { up.box(-w, w, 1.1, 2.7, -0.42 - j, -0.38 - j, white, R['banner' + h % 5], 1); up.box(-w, w, 1.1, 2.7, -0.44 - j, -0.39 - j, C('#d9d4c8'), R.plain, 16); }
      for (const q of [-1, 1]) up.box(q * w * 0.8 - 0.05, q * w * 0.8 + 0.05, 0.5, kind < 4 ? 1.95 : 2.75, -0.5 - j, -0.42 - j, IRON, R.plain, 15); }
    // Arrow boards along the outside of every corner.
    for (let s = 0, last = -99; s < L.len; s += 6) { const a = loopAt(s - 16), b = loopAt(s + 16), t = angleTo(Math.atan2(a.tx, a.tz), Math.atan2(b.tx, b.tz)); if (Math.abs(t) < 0.42 || s - last < 9) continue; last = s; const o = loopAt(s), k = t > 0 ? 1 : -1, d = reach(o, k) + 0.6, x = o.x - o.tz * k * d, z = o.z + o.tx * k * d;   // k: the outside of the bend lies to the right when the road turns left
      const nx = o.tz * k * 0.94 - o.tx * 0.35, nz = -o.tx * k * 0.94 - o.tz * 0.35; frame(x, g0(x, z), z, nx, nz); const r = R.arrow, q = k > 0 ? { u0: r.u1, u1: r.u0, v0: r.v0, v1: r.v1 } : r; up.box(-2.2, 2.2, 2.8, 4.2, -0.05, 0.05, C('#14171a'), R.plain, 30); up.lq(-2.2, 2.8, 0.06, 2.2, 2.8, 0.06, 2.2, 4.2, 0.06, -2.2, 4.2, 0.06, white, q); for (const a2 of [-1.7, 1.7]) up.box(a2 - 0.06, a2 + 0.06, 0, 2.85, -0.05, 0.03, IRON, R.plain, 15); }
    // Start: gantry, line, ten boxes.
    const o = loopAt(line), l = -reach(o, -1), r = reach(o, 1), y = Math.max(g0(o.x, o.z), g0(o.x - o.tz * l, o.z + o.tx * l), g0(o.x - o.tz * r, o.z + o.tx * r)), RED = C('#c9371f'); frame(o.x, y, o.z, -o.tx, -o.tz);
    for (const a of [l + 0.1, r - 0.1]) { for (const q of [-0.5, 0.5]) for (const p of [-0.35, 0.35]) up.bar(fx(a + p, q), F.y - 1, fz(a + p, q), fx(a + p, q), F.y + 9.3, fz(a + p, q), 0.13, IRON); for (let h = 0; h < 9; h += 1.5) up.bar(fx(a - 0.35, 0.5), F.y + h, fz(a - 0.35, 0.5), fx(a + 0.35, 0.5), F.y + h + 1.5, fz(a + 0.35, 0.5), 0.08, IRON); up.box(a - 0.6, a + 0.6, 0, 1.1, -0.7, 0.7, white, R.shutR, 15); }
    up.box(l, r, 6.5, 6.75, -0.5, 0.5, IRON, R.plain, 63); up.box(l, r, 9.1, 9.35, -0.5, 0.5, IRON, R.plain, 63); const bw = Math.min(r - l - 1, 18.5) / 2; up.box(l, r, 6.75, 9.1, -0.42, 0.5, RED, R.plain, 3); up.box(-bw, bw, 6.8, 9.05, 0.5, 0.54, white, R.startB, 1); up.box(-bw, bw, 6.8, 9.05, -0.47, -0.43, white, R.startB, 2);
    for (let i = -2; i < 3; i++) { up.box(i * 1.5 - 0.5, i * 1.5 + 0.5, 5.4, 6.45, -0.1, 0.3, C('#14171a'), R.plain, 63); up.lathe(fx(i * 1.5, 0.31), F.y + 5.72, fz(i * 1.5, 0.31), [[0.3, 0], [0.3, 0.4]], 8, white, R.lampR); }
    for (let i = 0; i < 3; i++) paint(flat, o, 0.2, 4.2, lerp(l, r, i / 3) + 0.1, lerp(l, r, (i + 1) / 3), white, R.cheq, 0.055);
    for (let i = 0; i < 10; i++) { const p = Rules.onLoop(L, line - 8 - i * 6.5, i % 2 ? 3.7 : -3.7), q = { x: p.x, z: p.z, tx: Math.sin(p.yaw), tz: Math.cos(p.yaw) }, c = i === 7 ? C('#ffc400') : C('#ece6d8'); paint(flat, q, 2.7, 2.95, -1.45, 1.45, c); for (const e of [-1.45, 1.23]) paint(flat, q, 0.6, 2.7, e, e + 0.22, c); }
    dressing = [mesh(up, cityM.far, 'event'), mesh(flat, paintM, 'eventpaint')];
  }
  // Closing a circuit clears the road of cameras and street furniture; opening the city puts them back.
  function circuit(on) {
    undress(); for (const m of markers) m.visible = !on; if (on) dress();
    for (const s of smashables.values()) if (s.kind === 'prop' || s.kind === 'snitch') { s.cleared = on && World.sdf(s.x, s.z) < 1; refresh(s); }
  }

  // ---- green things -------------------------------------------------------------------------------------------------------
  // Cards with normals pointing out of the crown, so a handful of quads shade like a rounded mass.
  function card(b, x, y, z, w, h, yaw, tilt, r, c, cx, cy, cz) {
    const ux = Math.cos(yaw), uz = Math.sin(yaw), vx = -uz * Math.sin(tilt), vy = Math.cos(tilt), vz = ux * Math.sin(tilt); b.room(4, 6); const s = b.n;
    for (const [p, q, u, v] of [[-1, -1, r.u0, r.v0], [1, -1, r.u1, r.v0], [1, 1, r.u1, r.v1], [-1, 1, r.u0, r.v1]]) { const X = x + ux * w * p + vx * h * q, Y = y + vy * h * q, Z = z + uz * w * p + vz * h * q; let nx = X - cx, ny = Y - cy + 0.4, nz = Z - cz; const l = Math.hypot(nx, ny, nz) || 1; b.v(X, Y, Z, nx / l, ny / l, nz / l, u, v, c); }
    b.idx(s, s + 1, s + 2); b.idx(s, s + 2, s + 3);
  }
  function tree(kind, x, z, s) {
    const y = g0(x, z) - 0.2, b = bin('leaf', x, z), t = bin('base', x, z), a = rnd() * TAU, bark = C('#4d4136');
    if (kind === 'poplar') { const h = 6.6 * s, c = C(pick(['#dfe6b8', '#c9d6a4', '#e8dfa8'])); t.tube(x, z, y, y + 2.4, 0.2, 0.15, 5, bark, R.plain, false); for (let k = 0; k < 3; k++) card(b, x, y + h + 0.9, z, 1.7 * s, h, a + k * Math.PI / 3, 0, LEAF.poplar, c, x, y + h * 0.8, z); }
    if (kind === 'broad') { const h = 3.4 * s, r = 2.7 * s, c = C(pick(['#dfe6b4', '#ccd6a0', '#e9d99c', '#d3dcae', '#f0cf8c'])); t.tube(x, z, y, y + h + 0.8, 0.26 * s, 0.13 * s, 5, bark, R.plain, false); for (let k = 0; k < 7; k++) { const q = a + k * 2.4, f = k ? 0.52 * r : 0, py = y + h + r * (0.5 + (k % 3) * 0.32); card(b, x + Math.cos(q) * f, py, z + Math.sin(q) * f, r * 0.86, r * 0.78, q + 1.2, (k % 3 - 1) * 0.5, LEAF.broad, c, x, y + h + r * 0.7, z); } }
    if (kind === 'pine') { const h = 7.4 * s, c = C(pick(['#a9b98c', '#b9c493', '#9db08a'])), lx = Math.cos(a) * 0.8 * s, lz = Math.sin(a) * 0.8 * s; t.bar(x, y, z, x + lx, y + h, z + lz, 0.34 * s, C('#7a5642')); for (let k = 0; k < 6; k++) { const q = a + k * 1.05; card(b, x + lx + Math.cos(q) * 1.5 * s, y + h + (k % 2) * 0.8 * s, z + lz + Math.sin(q) * 1.5 * s, 3 * s, 1.25 * s, q + 1.57, k % 2 ? 0.5 : 0.95, LEAF.pine, c, x + lx, y + h - 1.5, z + lz); } }
    if (kind === 'scrub') { const c = C(pick(['#cdd3a0', '#b9c08c', '#e0d498'])); for (let k = 0; k < 2; k++) card(b, x, y + 0.8 * s, z, 1.9 * s, 0.9 * s, a + k * 1.57, 0, LEAF.scrub, c, x, y - 0.6, z); }
  }
  function plant() {
    for (const [p, q, o, low] of hedge) { const x = p[0], z = p[1], b = bin('leaf', o[0], o[1]), h = low ? 1.5 : 1.9, dx = q[0] - x, dz = q[1] - z, l = Math.hypot(dx, dz) || 1, nx = -dz / l, nz = dx / l, c = C(pick(['#b9c78e', '#a9bb84', '#c6cc92'])), r = LEAF.hedge, back = low ? 0.7 : 0.2; for (const k of [0, 0.7]) { b.room(4, 6); const s = b.n, X = -nx * (k + back), Z = -nz * (k + back); b.v(x + X, g0(x, z) + 0.2, z + Z, nx * 0.8, 0.6, nz * 0.8, r.u0, r.v0, c); b.v(q[0] + X, g0(q[0], q[1]) + 0.2, q[1] + Z, nx * 0.8, 0.6, nz * 0.8, r.u1, r.v0, c); b.v(q[0] + X, g0(q[0], q[1]) + h + k * 0.3, q[1] + Z, nx * 0.4, 0.9, nz * 0.4, r.u1, r.v1, c); b.v(x + X, g0(x, z) + h + k * 0.3, z + Z, nx * 0.4, 0.9, nz * 0.4, r.u0, r.v1, c); b.idx(s, s + 1, s + 2); b.idx(s, s + 2, s + 3); } }
    for (let z = B.z0 + 8; z < B.z1; z += 10) for (let x = B.x0 + 8; x < B.x1; x += 10) {
      const px = x + rr(-4, 4), pz = z + rr(-4, 4), d = wallAt(px, pz), y = g0(px, pz); if (d < 3.6 || y < 2.5 || kept(px, pz, 2) || top[cellAt(px, pz)] > y + 1.2 || World.isSea(px, pz)) continue;
      const wood = Math.sin(px * 0.013 + 2) * Math.cos(pz * 0.017) + Math.sin(px * 0.04 - pz * 0.03) * 0.4, far = d > 38, high = y > 34 || px > 1100, q = rnd();
      if (inRavelin(px, pz)) { if (d > 9 && !(px > 1720 && px < 2540 && q > 0.13)) tree(q < 0.1 || rnd() < 0.6 ? 'pine' : 'broad', px, pz, rr(0.8, 1.35)); else if (q > 0.86) tree('scrub', px, pz, rr(0.8, 1.4)); continue; }
      if (inTown(px, pz)) { if (q < 0.1 && d > 6) tree('broad', px, pz, rr(0.8, 1.2)); continue; }
      if (q < (wood > 0 ? 0.42 : 0.12) * (far ? 0.5 : 1)) tree(high && rnd() < 0.75 ? 'pine' : 'broad', px, pz, rr(0.8, 1.35)); else if (q > (far ? 0.9 : 0.72)) tree('scrub', px, pz, rr(0.8, 1.5));
    }
  }

  // ---- roads: paint, tyre marks, lamps, gantries ---------------------------------------------------------------------------
  // Flat strip on the road from (s0, l0) to (s1, l1), w wide.
  function strip(e, s0, s1, l0, w, c, l1 = l0) { const a = World.at(e, s0, l0 - w / 2), b = World.at(e, s0, l0 + w / 2), p = World.at(e, s1, l1 + w / 2), q = World.at(e, s1, l1 - w / 2), h = 0.035; bin('marks', a.x, a.z).quad(a.x, g0(a.x, a.z) + h, a.z, b.x, g0(b.x, b.z) + h, b.z, p.x, g0(p.x, p.z) + h, p.z, q.x, g0(q.x, q.z) + h, q.z, c); }
  function buildRoads() {
    const WHITE = C('#d9d4c6'), YELLOW = C('#d9a020'), rank = { highway: 3, hill: 2, causeway: 2, avenue: 1, alley: 0 };
    for (const e of World.edges) {
      if (e.cls === 'alley') continue;
      // Where this road's own markings start: clear of every road that crosses it, unless that road gives way to it.
      const start = (node, rev) => { const list = World.nodes[node].edges.map(i => World.edges[i]).filter(o => o !== e && o.cls !== 'alley' && o.name !== e.name && rank[o.cls] >= rank[e.cls]); if (!list.length) return 0; for (let s = 0; s < 70; s += 1) { const p = World.at(e, rev ? e.len - s : s); let ok = true; for (const o of list) { const flip = o.b === node; for (let k = 0; k < 14 && ok; k++) { const i = flip ? o.n - 1 - k : k; if (i < 0 || i >= o.n) break; if (Math.hypot(o.x[i] - p.x, o.z[i] - p.z) < o.half + e.half * 0.55 + 3) ok = false; } } if (ok) return s; } return 20; };
      const s0 = start(e.a, false), s1 = e.len - start(e.b, true), town = TOWN.has(e.id), H = e.half, tun = e.tunnel ? [TUN[0], e.len - TUN[1]] : null;
      const clear = (s, l, m) => { const p = World.at(e, s, l); return roadAt(p.x, p.z) > m && !World.inGap(p.x, p.z) && !World.rampH(p.x, p.z) && !(tun && s > tun[0] && s < tun[1]); };
      // Edge lines stop wherever the asphalt opens into a side road.
      const edge = e.cls === 'avenue' ? YELLOW : WHITE, inset = e.cls === 'avenue' ? 0.55 : 0.7;
      for (let s = s0; s < s1 - 1; s += 5) for (const k of [-1, 1]) { const n = Math.min(s1, s + 5), l = k * (H - inset); if (clear(s, l, -inset - 0.35) && clear(n, l, -inset - 0.35)) { strip(e, s, n, l, e.cls === 'avenue' ? 0.12 : 0.22, edge); if (town && e.cls === 'avenue') strip(e, s, n, l - k * 0.25, 0.12, edge); } }
      if (e.lanes || e.cls === 'causeway') {
        const a = s0 + (town && s0 ? 7 : 0), z = s1 - (town && s1 < e.len ? 7 : 0);
        for (let k = 1; k < e.lanes; k++) for (const d of [-1, 1]) for (let s = a; s < z - 5; s += 11) if (clear(s + 2, d * k * e.laneW, -99)) strip(e, s, s + 5, d * k * e.laneW, 0.18, WHITE);
        // Centre: a solid pair on the big roads, long dashes elsewhere.
        for (let s = a; s < z - 4; s += e.lanes > 1 ? 5 : 10) if (clear(s + 2, 0, -99)) for (const o of e.lanes > 1 ? [-0.2, 0.2] : [0]) strip(e, s, Math.min(z, s + (e.lanes > 1 ? 5 : 6)), o, 0.15, WHITE);
      }
      // Zebras and stop lines, on the side traffic arrives from. An arrow in each lane before them.
      if (town && e.cls === 'avenue') for (const [s, d, used] of [[s0, 1, s0 > 0], [s1, -1, s1 < e.len]]) {
        if (!used) continue; for (let l = -H + 0.9; l < H - 0.6; l += 1.25) strip(e, s, s + d * 3.4, l, 0.62, WHITE); strip(e, s + d * 5, s + d * 5.5, -d * (H / 2 - 0.1), H - 0.9, WHITE);
        for (let k = 0; k < e.lanes; k++) { const l = -d * (k + 0.5) * e.laneW, q = s + d * 13; strip(e, q, q + d * 3.4, l, 0.2, WHITE); for (const o of [-1, 1]) strip(e, q - d * 1.4, q + d * 0.5, l, 0.22, WHITE, l + o * 0.65); }
      }
      wear(e, s0, s1);
      lamps(e, town);
      if (e.cls === 'highway') for (let s = HB.includes(e) ? e === HB[0] ? 84 : e.len - 84 : 150; s < e.len - 60; s += 330) gantry(e, s);
      if (e.cls === 'highway' || e.cls === 'hill' || e.cls === 'causeway') bends(e);
      if (e.cls !== 'avenue' && e.name !== 'The Strand') beats(e, s0, s1);
    }
    // Paving bands across the square, circling the fountain.
    const sq = MAP.lots.find(l => l.kind === 'square'), f = MAP.solids.find(s => s.kind === 'fountain'), pale = C('#b9ae98'), mb = () => bin('marks', sq.x, sq.z), line = (x0, z0, x1, z1, w) => { const n = Math.max(1, Math.hypot(x1 - x0, z1 - z0) / 8 | 0), dx = x1 - x0, dz = z1 - z0, l = Math.hypot(dx, dz), ox = -dz / l * w / 2, oz = dx / l * w / 2; for (let i = 0; i < n; i++) { const ax = lerp(x0, x1, i / n), az = lerp(z0, z1, i / n), bx = lerp(x0, x1, (i + 1) / n), bz = lerp(z0, z1, (i + 1) / n), h = (x, z) => g0(x, z) + 0.03; if (World.rampH(ax, az) || World.rampH(bx, bz)) continue; mb().quad(ax - ox, h(ax - ox, az - oz), az - oz, ax + ox, h(ax + ox, az + oz), az + oz, bx + ox, h(bx + ox, bz + oz), bz + oz, bx - ox, h(bx - ox, bz - oz), bz - oz, pale); } };
    for (const [r, w] of [[24, 1.4], [40, 0.8], [58, 1.4]]) for (let i = 0; i < 40; i++) { const a = i / 40 * TAU, b = (i + 1) / 40 * TAU; line(f.x + Math.cos(a) * r, f.z + Math.sin(a) * r, f.x + Math.cos(b) * r, f.z + Math.sin(b) * r, w); }
    for (let i = 0; i < 16; i++) { const a = i / 16 * TAU, k = Math.min(128 / Math.abs(Math.cos(a) + 1e-6), 92 / Math.abs(Math.sin(a) + 1e-6)); line(f.x + Math.cos(a) * 25, f.z + Math.sin(a) * 25, f.x + Math.cos(a) * k, f.z + Math.sin(a) * k, 0.7); }
    // Dock floor: bay lines and a yellow crane way.
    const dk = MAP.lots.find(l => l.kind === 'docks'); for (let x = dk.x - 230; x < dk.x + 235; x += 14) line2(x, dk.z - 88, x, dk.z - 70, 0.2, C('#d9d4c6')); for (const z of [dk.z + 62, dk.z + 74]) line2(dk.x - 236, z, dk.x + 236, z, 0.3, C('#d9a020')); for (const s of MAP.solids) if (s.kind === 'containers' || s.kind === 'crane') { const w = s.w / 2 + 1.4, d = s.d / 2 + 1.4; for (const [a, b, c, e] of [[-w, -d, w, -d], [w, -d, w, d], [w, d, -w, d], [-w, d, -w, -d]]) line2(s.x + a, s.z + b, s.x + c, s.z + e, 0.3, C('#d9a020')); }
    const inner = (x, z) => World.sdf(x, z) < -2; for (const z of [dk.z - 40, dk.z + 8, dk.z + 40]) for (let x = dk.x - 232; x < dk.x + 226; x += 11) if (inner(x, z) && inner(x + 5, z)) { line2(x, z, x + 5, z, 0.22, C('#d9d4c6')); frame(x + 8, g0(x + 8, z), z, 1, 0); bin('detail', x + 8, z).box(-0.1, 0.1, 0.01, 0.06, -0.08, 0.08, C('#ffffff'), R.lampW, 19, R.lampW); }
    for (let x = dk.x - 220; x < dk.x + 226; x += 24) for (const [z0, z1] of [[-66, -42], [-38, 6], [10, 38], [42, 60]]) if (inner(x, dk.z + z0) && inner(x, dk.z + z1)) line2(x, dk.z + z0, x, dk.z + z1, 0.3, C('#3a3f40'));
    // Mill Yard: tram rails sunk in the setts, loading bays, a ring of white round the stack.
    const my = YARD, stk = MAP.solids.find(s => s.kind === 'chimney'); for (const z of [my.z - 62, my.z + 74]) for (const o of [0, 1.5]) line2(my.x - 118, z + o, my.x + 118, z + o, 0.16, C('#8d9596')); for (let k = 0; k < 9; k++) { const x = my.x - 96 + k * 24; line2(x, my.z - 112, x, my.z - 94, 0.22, C('#d9d4c6')); line2(x, my.z + 96, x, my.z + 112, 0.22, C('#d9d4c6')); }
    for (let i = 0; i < 28; i++) { const a = i / 28 * TAU, b = (i + 0.6) / 28 * TAU; line2(stk.x + Math.cos(a) * 13, stk.z + Math.sin(a) * 13, stk.x + Math.cos(b) * 13, stk.z + Math.sin(b) * 13, 0.5, C('#d9d4c6')); }
    function line2(x0, z0, x1, z1, w, c) { const l = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, l / 10 | 0), ox = -(z1 - z0) / l * w / 2, oz = (x1 - x0) / l * w / 2; for (let i = 0; i < n; i++) { const ax = lerp(x0, x1, i / n), az = lerp(z0, z1, i / n), bx = lerp(x0, x1, (i + 1) / n), bz = lerp(z0, z1, (i + 1) / n), y = g0(ax, az) + 0.03; if (World.rampH(ax, az) || World.rampH(bx, bz)) continue; bin('marks', ax, az).quad(ax - ox, y, az - oz, ax + ox, y, az + oz, bx + ox, y, bz + oz, bx - ox, y, bz - oz, c); } }
  }
  function wear(e, s0, s1) {
    const half = e.lanes || 1, n = half * 2, w = e.laneW, h = 0.02;
    for (let s = Math.max(0, s0 - 6); s < Math.min(e.len, s1 + 6) - 0.5; s += 6) { const t = Math.min(e.len, Math.min(s1 + 6, s + 6)), fade = q => 255 * clamp(Math.min(s0 > 0 ? (q - s0 + 6) / 14 : 1, s1 < e.len ? (s1 + 6 - q) / 14 : 1), 0, 1) | 0;
      for (let k = 0; k < n; k++) { const l = (k - half) * w, a = World.at(e, s, l), b = World.at(e, s, l + w), p = World.at(e, t, l + w), q = World.at(e, t, l); if (e.gap && (opened(a.x, a.z) || opened(p.x, p.z))) continue; bin('wear', a.x, a.z).quad(a.x, g0(a.x, a.z) + h, a.z, b.x, g0(b.x, b.z) + h, b.z, p.x, g0(p.x, p.z) + h, p.z, q.x, g0(q.x, q.z) + h, q.z, C('#ffffff'), { u0: k * 1.37 % 1 > 0.5 ? 1 : 0, u1: k * 1.37 % 1 > 0.5 ? 0 : 1, v0: s / 24 + k * 0.37, v1: t / 24 + k * 0.37 }, fade(s), fade(t)); } }
  }
  // One lamp every 28 m. Big roads: tall posts on both sides, arms over the lanes. Town streets: lanterns slung on wires from wall to wall.
  function lamps(e, town) {
    const IRON = C('#2b3638'), POLE = C('#8f9a9b'), W = e.half + e.verge, n = Math.max(1, Math.round(e.len / 28)), gap = e.len / n;
    for (let i = 0; i < n; i++) {
      const s = (i + 0.5) * gap; if (e.tunnel && s > TUN[0] - 6 && s < e.len - TUN[1] + 6) continue;
      const slung = town && e.cls !== 'highway', c = World.at(e, s); if (e.gap && (opened(c.x, c.z) || World.rampH(c.x, c.z))) continue;
      if (slung) {
        const a = World.at(e, s, -W - 0.2), b = World.at(e, s, W + 0.2); const oa = wallAt(a.x, a.z) < -0.4, ob = wallAt(b.x, b.z) < -0.4; if (oa && ob) continue;
        if (oa || ob) {   // open on one side: a lantern on a long bracket instead of a wire
          const k = oa ? 1 : -1, p = World.at(e, s, k * (W + 0.1)), t = World.at(e, s, k * (W - 5)), y = c.y + 7.6, d = bin('mid', p.x, p.z); if (top[cellAt(p.x + (p.x - t.x) * 0.6, p.z + (p.z - t.z) * 0.6)] < y - 1.5) continue;
          d.bar(p.x, y + 0.5, p.z, t.x, y + 0.7, t.z, 0.14, IRON); d.bar(p.x, y - 1, p.z, lerp(p.x, t.x, 0.5), y + 0.55, lerp(p.z, t.z, 0.5), 0.1, IRON); d.lathe(t.x, y - 0.1, t.z, [[0.12, 0], [0.32, 0.05], [0.38, 0.5], [0.08, 0.8]], 6, C('#ffffff'), R.lampW); d.lathe(t.x, y + 0.35, t.z, [[0.62, 0], [0.4, 0.22], [0.06, 0.4]], 8, IRON); pools.push([lerp(t.x, c.x, 0.4), lerp(t.z, c.z, 0.4), 1.1]); halos.push([t.x, y + 0.2, t.z, 2.6]); continue; }
        const d = bin('detail', c.x, c.z), q = bin('mid', c.x, c.z), h = e.cls === 'alley' ? 6 : 8.2, y = c.y + h;
        for (const [p, k] of [[a, -1], [b, 1]]) { d.bar(p.x, y + 1.3, p.z, c.x, y, c.z, 0.05, IRON); }
        frame(c.x, y, c.z, -c.tz, c.tx); pools.push([c.x, c.z, 1]); halos.push([c.x, y - 0.4, c.z, 2.6]); q.lathe(c.x, y - 0.75, c.z, [[0.12, 0], [0.3, 0.05], [0.36, 0.5], [0.08, 0.8]], 6, C('#ffffff'), R.lampW); q.lathe(c.x, y - 0.3, c.z, [[0.62, 0], [0.4, 0.22], [0.06, 0.4]], 8, IRON); if (e.cls === 'alley') continue;
        if (inRavelin(c.x, c.z)) { if (i % 3 !== 1) continue;   // washing, not bunting
          for (let k = -5; k <= 5; k++) { const h = Math.abs(k * 7 + i * 3) % 5, t = Math.abs(k) / 6; if (!k || h === 0) continue; const p = k < 0 ? a : b, x = lerp(c.x, p.x, t), z = lerp(c.z, p.z, t), yy = y + 1.3 * t, w = 0.5 + h * 0.12, dx = (b.x - a.x) / (2 * W) * w, dz = (b.z - a.z) / (2 * W) * w, l = C(['#e6e0d2', '#c9d0cf', '#d8c9a8', '#8f9ea6', '#b0604a'][(h + i) % 5]), H = 0.8 + h * 0.2; d.quad(x - dx, yy - H, z - dz, x + dx, yy - H, z + dz, x + dx, yy, z + dz, x - dx, yy, z - dz, l); d.quad(x + dx, yy - H, z + dz, x - dx, yy - H, z - dz, x - dx, yy, z - dz, x + dx, yy, z + dz, l); }
          continue; }
        if (i % 3 === 1) for (let k = -3; k <= 3; k++) { if (!k) continue; const t = Math.abs(k) / 4, x = lerp(c.x, (k < 0 ? a : b).x, t), z = lerp(c.z, (k < 0 ? a : b).z, t), yy = y + 1.3 * t; d.quad(x - c.tz * -0.28, yy - 0.75, z - c.tx * 0.28, x - c.tz * 0.28, yy - 0.75, z + c.tx * 0.28, x - c.tz * 0.34, yy, z + c.tx * 0.34, x + c.tz * 0.34, yy, z - c.tx * 0.34, C(['#c8452b', '#e8dcc0', '#2f5a52'][Math.abs(k + i) % 3])); }
        continue;
      }
      for (const k of e.cls === 'highway' ? [-1, 1] : [i % 2 ? 1 : -1]) {
        const p = World.at(e, s, k * (W + 0.28)); if (Math.abs(wallAt(p.x, p.z) - 0.28) > 0.7) continue; const b = bin('mid', p.x, p.z), y = g0(p.x, p.z), tall = e.cls === 'highway' ? 10 : e.cls === 'causeway' ? 5.4 : 7.4, arm = e.cls === 'highway' ? 5.4 : e.cls === 'causeway' ? 0.9 : 3.6, nx = c.x - p.x, nz = c.z - p.z, l = Math.hypot(nx, nz), col = e.cls === 'highway' ? POLE : IRON; frame(p.x, y, p.z, nx / l, nz / l);
        b.tube(p.x, p.z, y - 0.3, y + tall, e.cls === 'highway' ? 0.15 : 0.12, 0.08, 6, col, R.plain, false); b.bar(p.x, y + tall - 0.7, p.z, fx(0, arm * 0.45), y + tall + 0.25, fz(0, arm * 0.45), 0.1, col); b.bar(fx(0, arm * 0.45), y + tall + 0.25, fz(0, arm * 0.45), fx(0, arm), y + tall + 0.32, fz(0, arm), 0.1, col);
        b.box(-0.2, 0.2, tall + 0.2, tall + 0.4, arm - 0.4, arm + 0.75, col); b.box(-0.16, 0.16, tall + 0.14, tall + 0.2, arm - 0.3, arm + 0.65, C('#ffffff'), R.lampW, 47, R.lampW); pools.push([fx(0, arm), fz(0, arm), e.cls === 'causeway' ? 0.6 : 1]); halos.push([fx(0, arm + 0.2), y + tall + 0.1, fz(0, arm + 0.2), 2.8]);
      }
    }
  }
  function gantry(e, s) {
    const W = e.half + e.verge, c = World.at(e, s), a = World.at(e, s, -W - 0.5), b = World.at(e, s, W + 0.5), y = c.y, h = 7.2, G = C('#7f8b8c'), t = bin('base', c.x, c.z); if (wallAt(a.x, a.z) < 0 || wallAt(b.x, b.z) < 0) return;
    for (const p of [a, b]) { t.tube(p.x, p.z, g0(p.x, p.z) - 1, y + h + 1.2, 0.26, 0.22, 8, G); } for (const [dy, o] of [[0, 0], [1.1, 0], [0, 0.8], [1.1, 0.8]]) t.bar(a.x + c.tx * o, y + h + dy, a.z + c.tz * o, b.x + c.tx * o, y + h + dy, b.z + c.tz * o, 0.14, G);
    const n = 12; for (let i = 0; i < n; i++) { const p = f => [lerp(a.x, b.x, f), lerp(a.z, b.z, f)], u = p(i / n), v = p((i + 1) / n), f = i % 2; t.bar(u[0], y + h + (f ? 1.1 : 0), u[1], v[0], y + h + (f ? 0 : 1.1), v[1], 0.08, G); }
    const goes = (e, d) => {   // what lies the way you are heading, for the roads to and round Ravelin
      const to = d > 0 ? e.b : e.a, k = +to.slice(1); if (e.name === 'Halden Bridge') return d > 0 ? 0 : 4; if (e.name === 'Ravelin Pass') return d > 0 ? 0 : 2;
      if (e.name === 'The Ramparts') return d > 0 ? (k >= 5 && k <= 9 ? 2 : 3) : k >= 2 && k <= 5 ? 1 : 3; if ((e.a === 'S5' && d > 0) || (e.a === 'S6' && d < 0)) return 1; if (e.a === 'E1' && d > 0) return 0; return -1; };
    const pickSign = d => { const g = goes(e, d); if (g >= 0) return 'sign' + g; const q = World.at(e, d > 0 ? e.len : 0); return 'road' + (q.x > 500 ? (q.z > 300 ? 1 : 4) : q.x < -800 ? (q.z < -200 ? 2 : 3) : 0); };
    for (const d of [1, -1]) { const q = World.at(e, s, d * e.half * 0.5); frame(q.x - c.tx * d * 0.5, y + h, q.z - c.tz * d * 0.5, -c.tx * d, -c.tz * d); t.box(-4.3, 4.3, -0.75, 1.95, -0.12, 0, C('#39474a'), R.plain, 63); t.lq(-4.2, -0.65, 0.02, 4.2, -0.65, 0.02, 4.2, 1.85, 0.02, -4.2, 1.85, 0.02, C('#ffffff'), R[pickSign(d)]);
      const Z = C('#a3adae'), Z2 = C('#c3cbca'); t.lq(4.2, -0.65, -0.13, -4.2, -0.65, -0.13, -4.2, 1.85, -0.13, 4.2, 1.85, -0.13, Z, R.corr); for (const h2 of [-0.35, 0.6, 1.55]) t.box(-4.2, 4.2, h2 - 0.07, h2 + 0.07, -0.26, -0.13, Z2, R.plain, 50); for (const a2 of [-3, 0, 3]) t.box(a2 - 0.09, a2 + 0.09, -0.9, 2.05, -0.36, -0.26, Z2, R.plain, 14); }
  }
  // Things in the surface that tick past where there is nothing else to look at: reflecting studs, and joints on the causeway.
  function beats(e, s0, s1) {
    const lines = [0]; for (let k = 1; k < e.lanes; k++) lines.push(k * e.laneW, -k * e.laneW); const free = (x, z) => !(e.gap && (opened(x, z) || World.rampH(x, z))), dark = C('#15181a'), steel = C('#8f9694'), white = C('#ffffff');
    for (let s = s0 + 8; s < s1 - 3; s += 11) { if (e.tunnel && s > TUN[0] && s < e.len - TUN[1]) continue;
      for (const l of [...lines, e.half - 1.1, 1.1 - e.half]) { const p = World.at(e, s, l); if (!free(p.x, p.z) || roadAt(p.x, p.z) > -0.6) continue; frame(p.x, g0(p.x, p.z), p.z, p.tx, p.tz); bin('detail', p.x, p.z).box(-0.1, 0.1, 0.01, 0.06, -0.08, 0.08, white, Math.abs(l) > e.half - 2 ? R.lampR : R.lampW, 19, Math.abs(l) > e.half - 2 ? R.lampR : R.lampW); } }
    if (e.cls === 'causeway') for (let s = s0 + 6; s < s1 - 2; s += 14) for (let k = 0; k < 4; k++) { const w = e.half / 2 + 0.3, l = (k - 1.5) * w, p = World.at(e, s, l); if (!free(p.x, p.z)) continue; strip(e, s, s + 0.34, l, w, dark); strip(e, s - 0.09, s, l, w, steel); strip(e, s + 0.34, s + 0.43, l, w, steel); }
  }
  // Chevron plates behind the wall on the outside of sharp bends.
  function bends(e) {
    for (let s = 20; s < e.len - 20; s += 12) { const a = World.at(e, s - 15), b = World.at(e, s + 15), t = angleTo(Math.atan2(a.tx, a.tz), Math.atan2(b.tx, b.tz)); if (Math.abs(t) < 0.14) continue; const k = t > 0 ? 1 : -1, ring = e.name === 'The Ramparts', p = World.at(e, s, k * (e.half + e.verge + (ring ? -0.1 : 0.7))), c = World.at(e, s), l = Math.hypot(c.x - p.x, c.z - p.z), q = bin('base', p.x, p.z); if (wallAt(p.x, p.z) < (ring ? -0.4 : 0.2) || (e.gap && (opened(p.x, p.z) || World.rampH(c.x, c.z))) || (e.tunnel && s > TUN[0] && s < e.len - TUN[1])) continue; frame(p.x, g0(p.x, p.z), p.z, (c.x - p.x) / l, (c.z - p.z) / l); q.box(-1.2, 1.2, 1.15, 2.1, -0.05, 0.04, C('#ffffff'), R.chev, 3); q.box(-0.9, -0.8, 0, 1.2, -0.05, 0, C('#6f7879')); q.box(0.8, 0.9, 0, 1.2, -0.05, 0, C('#6f7879')); }
  }

  // ---- the tunnel --------------------------------------------------------------------------------------------------------------
  function buildTunnel() {
    const e = World.edges.find(q => q.tunnel), s0 = TUN[0], s1 = e.len - TUN[1], W = e.half + e.verge, H = 4.4, TOP = 7.6, arc = [], cap = [];
    for (let i = 0; i <= 10; i++) { const a = Math.PI * i / 10; arc.push([-Math.cos(a) * W, H + Math.sin(a) * (TOP - H)]); } const ring = [[-W, -0.3], ...arc, [W, -0.3]];
    // Light is painted in: pools under each lamp, 16 m apart. u runs road, wall, vault; v runs along.
    const cv = canvas(512, 256), c = cv.getContext('2d'); c.fillStyle = '#4b4c4a'; c.fillRect(0, 0, 512, 256); c.fillStyle = '#5a5146'; c.fillRect(256, 0, 128, 256); c.fillStyle = '#40392f'; c.fillRect(384, 0, 128, 256);
    c.fillStyle = 'rgba(214,190,140,.55)'; c.fillRect(256, 0, 70, 256); c.strokeStyle = 'rgba(20,18,14,.35)'; for (let i = 0; i < 16; i++) { c.beginPath(); c.moveTo(256, i * 16); c.lineTo(384, i * 16); c.stroke(); } for (let i = 0; i < 6; i++) { c.beginPath(); c.moveTo(256 + i * 14, 0); c.lineTo(256 + i * 14, 256); c.stroke(); } c.fillStyle = '#d8321f'; c.fillRect(322, 0, 5, 256);
    c.fillStyle = '#c9b98f'; c.fillRect(27, 0, 3, 256); c.fillRect(226, 0, 3, 256); for (let i = 0; i < 2; i++) c.fillRect(126, i * 128 + 20, 4, 70);
    c.globalCompositeOperation = 'multiply'; const pool = (x, w, k) => { const g = c.createLinearGradient(0, 0, 0, 256); g.addColorStop(0, `rgb(${k},${k},${k})`); g.addColorStop(0.5, '#fff'); g.addColorStop(1, `rgb(${k},${k},${k})`); c.fillStyle = g; c.fillRect(x, 0, w, 256); }; pool(0, 256, 165); pool(256, 128, 120); pool(384, 128, 95);
    c.globalCompositeOperation = 'lighter'; const glow = c.createRadialGradient(0, 0, 0, 0, 0, 1); glow.addColorStop(0, 'rgba(255,170,80,.42)'); glow.addColorStop(1, 'rgba(255,170,80,0)'); for (const [x, sx, sy, x0, w] of [[128, 120, 100, 0, 256], [384, 100, 80, 256, 128], [384, 60, 70, 384, 128]]) { c.save(); c.beginPath(); c.rect(x0, 0, w, 256); c.clip(); c.translate(x, 128); c.scale(sx, sy); c.fillStyle = glow; c.fillRect(-9, -9, 18, 18); c.restore(); }
    c.globalCompositeOperation = 'source-over'; c.fillStyle = '#ffe2ae'; c.fillRect(386, 108, 12, 40);
    const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const b = new Batch(), at = (s, l, y) => { const p = World.at(e, s, l); return [p.x, g0(World.at(e, s).x, World.at(e, s).z) + y, p.z]; }, n = Math.round((s1 - s0) / 4), us = ring.map(([x, y], i) => (i === 0 || i === ring.length - 1 ? 0.505 : i === 1 || i === ring.length - 2 ? 0.745 : 0.995 - Math.abs(Math.abs(x) / W) * 0.24));
    for (let i = 0; i < n; i++) { const a = lerp(s0, s1, i / n), z = lerp(s0, s1, (i + 1) / n), v0 = a / 16, v1 = z / 16;
      for (let k = 0; k < ring.length - 1; k++) { const wall = k === 0 || k === ring.length - 2; b.quad(...at(a, ...ring[k]), ...at(z, ...ring[k]), ...at(z, ...ring[k + 1]), ...at(a, ...ring[k + 1]), C('#ffffff')); const q = b.n - 4, m = k >= 5 ? 1 : 0, u = [us[k], us[k], us[k + 1], us[k + 1]].map(x => (wall ? x : 0.755 + (0.995 - x))); [0, 1, 2, 3].forEach(j => { b.T[(q + j) * 2] = u[j]; b.T[(q + j) * 2 + 1] = j === 0 || j === 3 ? v0 : v1; }); }
      for (let k = 0; k < 14; k++) { const l0 = lerp(-W, W, k / 14), l1 = lerp(-W, W, (k + 1) / 14), y = (s, l) => { const p = World.at(e, s, l), t = smooth(5, 7.5, Math.abs(l)); let h = g0(p.x, p.z), m3 = 0; if (t > 0) { const g = (q, k2) => { const v = World.at(e, q, k2); return g0(v.x, v.z); }; for (let q = -20; q <= 20; q += 4) m3 += (g(s + q, l) - g(s + q, 0)) / 11; h = lerp(h, g(s, 0) + m3, t); } return [p.x, h + 0.05, p.z]; }; b.quad(...y(a, l0), ...y(a, l1), ...y(z, l1), ...y(z, l0), C('#ffffff')); const q = b.n - 4; [[k / 28, v0], [(k + 1) / 28, v0], [(k + 1) / 28, v1], [k / 28, v1]].forEach(([u, v], j) => { b.T[(q + j) * 2] = u; b.T[(q + j) * 2 + 1] = v; }); } }
    const m = new THREE.Mesh(b.geometry(), new THREE.MeshBasicMaterial({ map: tex, fog: false, side: THREE.DoubleSide, color: new THREE.Color(1.25, 1.25, 1.25), polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); m.matrixAutoUpdate = false; m.name = 'tunnel'; scene.add(m); extras.push({ m, x: e.x[e.n >> 1], z: e.z[e.n >> 1], r: 260 });
    // Hill over the top.
    const L = 28, hill = (s, l) => { const p = World.at(e, s), a = World.at(e, s, -L), z = World.at(e, s, L), f = (l + L) / (2 * L), q = World.at(e, s, l); return [q.x, Math.max(lerp(g0(a.x, a.z), g0(z.x, z.z), f) + Math.cos(l / L * Math.PI / 2) * 4 - 0.4, p.y + TOP + 1.4 - Math.max(0, Math.abs(l) - 16) * 2, Math.abs(l) > 20 ? g0(q.x, q.z) + 0.1 : -99), q.z]; }, mouth = (s, l) => { const p = hill(s, l); p[1] = Math.min(p[1], World.at(e, s).y + TOP + 1.6 + Math.min(s - s0, s1 - s) * 0.7); return p; };
    const green = C('#5e6733'), m2 = 16; for (let i = 0; i < 52; i++) for (let k = 0; k < m2; k++) { const a = lerp(s0, s1, i / 52), z = lerp(s0, s1, (i + 1) / 52), l0 = lerp(-L - 4, L + 4, k / m2), l1 = lerp(-L - 4, L + 4, (k + 1) / m2), p = mouth(a, l0), q = mouth(a, l1), r = mouth(z, l1), t = mouth(z, l0), o = bin('base', p[0], p[2]); o.quad(...p, ...q, ...r, ...t, green); stand([[p[0], p[2]], [q[0], q[2]], [r[0], r[2]], [t[0], t[2]]], p[1]); if (rnd() < 0.09 && i > 1 && i < 50) { const y = p[1] - g0(p[0], p[2]); cap.push([p[0], p[2], y]); } }
    // Portals: dressed stone round the arch, up to the turf.
    for (const [s, d] of [[s0, 1], [s1, -1]]) { const p = World.at(e, s), o = bin('base', p.x, p.z), y0 = g0(p.x, p.z), lim = C('#cdbcae'), w = 26, q = (l, y, k) => { const r = World.at(e, s, l); return [r.x - p.tx * d * k, y0 + y, r.z - p.tz * d * k]; }, crest = () => TOP + 2.6;
      const face = (a, b2, c2, d2, col, r) => (d < 0 ? o.quad(...b2, ...a, ...d2, ...c2, col, r) : o.quad(...a, ...b2, ...c2, ...d2, col, r)); let u = 0;
      for (let i = 0; i < 10; i++) { const [l0, h0] = arc[i], [l1, h1] = arc[i + 1]; for (let k = 0; k < 2; k++) { const f = t => [lerp(h0, crest(l0), t), lerp(h1, crest(l1), t)], [a0, b0] = f(k / 2), [a1, b1] = f((k + 1) / 2); face(q(l0, a0, 0.3), q(l1, b0, 0.3), q(l1, b1, 0.3), q(l0, a1, 0.3), lim, { ...R.stone, u0: l0 / 13, u1: l1 / 13 }); } const k1 = 1 + 0.9 / W; face(q(l0, h0, 0.55), q(l1, h1, 0.55), q(l1 * k1, H + (h1 - H) * 1.25 + 0.5, 0.55), q(l0 * k1, H + (h0 - H) * 1.25 + 0.5, 0.55), C('#eadfc6')); }
      for (const k of [-1, 1]) for (let i = 0; i < 4; i++) { const l0 = k * lerp(W, w, i / 4), l1 = k * lerp(W, w, (i + 1) / 4), a = Math.min(l0, l1), z = Math.max(l0, l1); for (let j = 0; j < 8; j++) { const f = (l, t) => lerp(-0.8, crest(l), t / 8); face(q(a, f(a, j), 0.3), q(z, f(z, j), 0.3), q(z, f(z, j + 1), 0.3), q(a, f(a, j + 1), 0.3), lim, { ...R.stone, u0: a / 13, u1: z / 13 }); } }
      for (let i = 0; i < 12; i++) { const a = lerp(-w, w, i / 12), z = lerp(-w, w, (i + 1) / 12); face(q(a, crest(a) - 0.3, 0.7), q(z, crest(z) - 0.3, 0.7), q(z, crest(z) + 0.15, 0.7), q(a, crest(a) + 0.15, 0.7), C('#e6dbc2')); face(q(a, crest(a) + 0.15, 0.7), q(z, crest(z) + 0.15, 0.7), q(z, crest(z) + 0.15, -0.6), q(a, crest(a) + 0.15, -0.6), C('#e6dbc2')); }
      for (const k of [-1, 1]) { const l0 = k * (W + 0.5) - 0.45, l1 = l0 + 0.9; face(q(l0, 0, 0.6), q(l1, 0, 0.6), q(l1, 4, 0.6), q(l0, 4, 0.6), C('#ffffff'), R.chev); face(q(k * 5.2 - 0.6, TOP + 0.5, 0.62), q(k * 5.2 + 0.6, TOP + 0.5, 0.62), q(k * 5.2 + 0.6, TOP + 0.75, 0.62), q(k * 5.2 - 0.6, TOP + 0.75, 0.62), C('#ffffff'), R.lampW); } }
    for (const [x, z, y] of cap) { const b2 = bin('leaf', x, z), c2 = C('#c3cb98'), s = rr(1, 1.8), g = g0(x, z) + y; for (let k = 0; k < 2; k++) card(b2, x, g + 0.7 * s, z, 1.9 * s, 0.9 * s, k * 1.57, 0, LEAF.scrub, c2, x, g - 0.6, z); }
  }

  // ---- landmarks, docks, open ground ------------------------------------------------------------------------------------------
  const extras = [];                                      // meshes outside the chunk grid: { m, x, z, r }
  // Landmarks show through more haze than anything else, so they can be steered by.
  const landmark = (x, z, r, fn, mat) => { const b = new Batch(); fn(b); const m = new THREE.Mesh(b.geometry(), mat); m.castShadow = m.receiveShadow = true; m.matrixAutoUpdate = false; m.name = 'landmark'; scene.add(m); };
  const lattice = (b, x0, y0, z0, x1, y1, z1, w0, w1, n, t, c) => {   // four-sided mast between two points
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, up = Math.abs(dy) > Math.hypot(dx, dz), l = Math.hypot(dx, dz) || 1, U1 = up ? [1, 0, 0] : [-dz / l, 0, dx / l], V1 = up ? [0, 0, 1] : [0, 1, 0], p = (f, a, q) => { const w = lerp(w0, w1, f) / 2; return [x0 + dx * f + (U1[0] * a + V1[0] * q) * w, y0 + dy * f + (U1[1] * a + V1[1] * q) * w, z0 + dz * f + (U1[2] * a + V1[2] * q) * w]; }, K = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let i = 0; i < n; i++) { const f = i / n, g = (i + 1) / n, col = Array.isArray(c[0]) ? c[i * 7 / n & 1] : c; for (let k = 0; k < 4; k++) { const a = K[k], q = K[(k + 1) % 4]; b.bar(...p(f, ...a), ...p(g, ...a), t, col); b.bar(...p(f, ...(i % 2 ? a : q)), ...p(g, ...(i % 2 ? q : a)), t * 0.6, col); b.bar(...p(g, ...a), ...p(g, ...q), t * 0.6, col); } } };
  function crane(b, x, z, y, yaw, legs, dep, h) {
    const nx = Math.sin(yaw), nz = Math.cos(yaw), Y = C('#d39b2a'), G = C('#56666a'), D = C('#2c3234'), at = (a, q) => [x + nz * a + nx * q, z - nx * a + nz * q];
    for (const a of [-1, 1]) for (const q of [-1, 1]) { const p = at(a * legs / 2, q * dep / 2), t = at(a * legs * 0.34, q * dep * 0.34); b.bar(p[0], y, p[1], t[0], y + h * 0.4, t[1], 0.9, G); b.bar(p[0], y, p[1], p[0], y + 1.6, p[1], 1.5, D); } frame(x, y, z, nx, nz);
    b.box(-legs * 0.42, legs * 0.42, h * 0.38, h * 0.43, -dep * 0.42, dep * 0.42, G, R.plain, 63); b.tube(x, z, y + h * 0.43, y + h * 0.52, 1.8, 1.8, 10, D); b.box(-2.6, 2.6, h * 0.52, h * 0.64, -6, 3, Y, R.corr); b.box(0.6, 2.7, h * 0.5, h * 0.6, 3, 5, C('#a9bcc2'), R.water, 63);
    const j0 = at(0, 2.5), j1 = at(0, 30), a0 = at(0, -2), tip = y + h; lattice(b, j0[0], y + h * 0.56, j0[1], j1[0], tip, j1[1], 2.4, 1, 11, 0.24, Y); lattice(b, a0[0], y + h * 0.62, a0[1], at(0, -3)[0], y + h * 0.93, at(0, -3)[1], 2.2, 1.2, 4, 0.22, Y); b.bar(at(0, -3)[0], y + h * 0.93, at(0, -3)[1], j1[0], tip, j1[1], 0.14, D); b.bar(j1[0], tip, j1[1], j1[0], y + h * 0.42, j1[1], 0.1, D); frame(j1[0], y + h * 0.4, j1[1], nx, nz); b.box(-0.5, 0.5, -0.6, 0.6, -0.3, 0.3, Y, R.chev, 63); b.box(-0.2, 0.2, h * 0.6 + 0.3, h * 0.6 + 0.8, -0.2, 0.2, C('#ffffff'), R.lampR, 63);
  }
  function setLandmarks() { for (const s of [[-1085, 1002, 16], [-668, 380, 24], [-716, 340, 24], [-205, -950, 24], [1196, 838, 10], [1200, 905, 10], [1052, -640, 12]]) spots.push({ x: s[0], z: s[1], r: s[2] });
    KILN = clearing('U3', 0.8, 17); SIGNAL = clearing('R7', Math.PI, 13); spots.push({ ...KILN, r: 20 }, { ...SIGNAL, r: 9 }); for (const g of GARAGES) if (!TOWN.has(g.e.id)) spots.push({ x: g.x, z: g.z, r: 17 }); }
  let KILN, SIGNAL;
  // The nearest ground to a junction with r metres free on every side, looking out from it in one direction (0 = south).
  function clearing(node, dir, r) { const n = World.nodes[node]; for (let d = 20; d < 200; d += 2) for (const o of [0, 0.15, -0.15, 0.35, -0.35]) { const x = n.x + Math.sin(dir + o) * d, z = n.z + Math.cos(dir + o) * d; if (wallAt(x, z) >= r) return { x, z }; } return { x: n.x, z: n.z }; }
  function buildLandmarks(mat) {
    const white = C('#fbf4e4'), stone = C('#cfc3a8'), dark = C('#29343a'), copper = C('#ffffff');
    landmark(-1085, 1002, 0, b => { const x = -1085, z = 1002; b.lathe(x, 0, z, [[26, -6], [22, 0.6], [17, 2.4], [12, 4.2], [11, 6]], 14, C('#6c675b')); b.lathe(x, 6, z, [[9, -2], [9, 1], [0, 1.02]], 16, stone, R.stone); for (const [y0, y1, r0, r1, c] of [[7, 17, 4.6, 4, white], [17, 25, 4, 3.55, C('#b2402a')], [25, 35, 3.55, 3, white]]) b.lathe(x, 0, z, [[r0, y0], [r1, y1]], 18, c); b.lathe(x, 35, z, [[3, 0], [4.3, 0.8], [4.3, 1.2], [0, 1.21]], 18, dark); b.lathe(x, 36.2, z, [[4.2, 0], [4.2, 1]], 12, dark); b.lathe(x, 36.2, z, [[2.3, 0], [2.3, 4]], 10, C('#ffffff'), R.lampW); b.lathe(x, 40.2, z, [[2.9, 0], [2.5, 0.9], [1.2, 2.2], [0.3, 2.8], [0.2, 5], [0, 5.1]], 12, copper, R.copper); frame(x + 9, 6, z - 8, -0.7, -0.7); b.box(-5, 5, -2, 4, -3, 3, white, R.plaster); b.lq(-5.4, 3.9, 3.5, 5.4, 3.9, 3.5, 5.4, 6.6, 0, -5.4, 6.6, 0, C('#e9eef0'), R.slate); b.lq(5.4, 3.9, -3.5, -5.4, 3.9, -3.5, -5.4, 6.6, 0, 5.4, 6.6, 0, C('#e9eef0'), R.slate); }, mat); disc(-1085, 1002, 5, 38);
    for (const [x, z, h, fill] of [[-668, 380, 34, 15], [-716, 340, 40, 27]]) { landmark(x, z, 0, b => { const y = g0(x, z) - 1, r = 19, n = 16, iron = C('#46675f'); b.lathe(x, y, z, [[r - 1.2, 0], [r - 1.2, fill * 0.55], [r - 1.6, fill * 0.55 + 0.2], [r - 1.6, fill], [r * 0.6, fill + 1.7], [0, fill + 2.3]], 28, C('#8a5a44'), R.corr); for (let i = 0; i < n; i++) { const a = i / n * TAU, c = (i + 1) / n * TAU, p = [x + Math.sin(a) * r, z + Math.cos(a) * r], q = [x + Math.sin(c) * r, z + Math.cos(c) * r]; b.bar(p[0], y, p[1], p[0], y + h, p[1], 0.62, iron); for (const f of [0.34, 0.67, 1]) b.bar(p[0], y + h * f, p[1], q[0], y + h * f, q[1], 0.44, iron); for (const f of [0, 0.34, 0.67]) { b.bar(p[0], y + h * f, p[1], q[0], y + h * (f + 0.33), q[1], 0.13, iron); b.bar(q[0], y + h * f, q[1], p[0], y + h * (f + 0.33), p[1], 0.13, iron); } } }, mat); disc(x, z, 17, g0(x, z) + fill); }
    landmark(-205, -950, 0, b => { const x = -205, z = -950, y = g0(x, z); b.lathe(x, y, z, [[15, -8], [15, 5], [15.6, 5.2], [15.6, 6]], 24, C('#fff6e4'), { ...R.arcade, u1: 3 }); b.lathe(x, y + 6, z, [[15.6, 0], [10.6, 0.02]], 24, stone); b.lathe(x, y + 6, z, [[10.4, 0], [10.4, 3.4], [11, 3.6], [11, 4.2]], 24, white); const d = []; for (let i = 0; i <= 8; i++) { const a = i / 8 * Math.PI / 2; d.push([Math.cos(a) * 10.6, Math.sin(a) * 10.6]); } b.lathe(x, y + 10.2, z, d, 28, copper, { ...R.copper }); const f = [0.35, 0.94]; for (let i = 0; i < 6; i++) { const a = i / 6 * 1.25 + 0.2, c = (i + 1) / 6 * 1.25 + 0.2, q = (t, w) => { const r = 10.85; return [x + f[0] * Math.cos(t) * r + f[1] * w, y + 10.2 + Math.sin(t) * r, z + f[1] * Math.cos(t) * r - f[0] * w]; }; b.quad(...q(a, -1.3), ...q(a, 1.3), ...q(c, 1.3), ...q(c, -1.3), C('#1a2022')); b.quad(...q(a, 1.3), ...q(a, -1.3), ...q(c, -1.3), ...q(c, 1.3), C('#1a2022')); } frame(x + 20, y - 1, z + 8, 0.35, 0.94); b.box(-6, 6, -6, 5, -4, 4, white, R.plaster); b.box(-6.4, 6.4, 5, 5.5, -4.4, 4.4, stone); }, mat); disc(-205, -950, 15, g0(-205, -950) + 14);
    for (const [x, z, yaw, h] of [[1196, 838, 2.3, 50], [1200, 905, 0.9, 58]]) { landmark(x, z, 0, b => { frame(x, 0, z, 1, 0); b.box(-9, 9, -6, 3, -9, 9, C('#98978e')); b.box(-9.2, 9.2, 2.4, 2.9, -9.2, 9.2, C('#e0b030')); crane(b, x, z, 3, yaw, 11, 9, h); }, mat); }
    landmark(1052, -640, 0, b => { const x = 1052, z = -640, y = g0(x, z), R1 = C('#c23a24'), W1 = C('#f1ece0'); lattice(b, x, y - 2, z, x, y + 104, z, 6.4, 1.1, 22, 0.34, [R1, W1]); b.bar(x, y + 104, z, x, y + 116, z, 0.3, W1); for (const h of [38, 74, 106]) { frame(x, y + h, z, 0, 1); b.box(-0.6, 0.6, 0, 0.9, -0.6, 0.6, C('#ffffff'), R.lampR, 63); } for (const [h, a] of [[70, 0.4], [82, 2.4], [62, 4.4]]) b.lathe(x + Math.sin(a) * 2, y + h, z + Math.cos(a) * 2, [[1.7, -0.2], [1.7, 0.9], [0, 1.2]], 12, white); for (let i = 0; i < 4; i++) { const a = i * TAU / 4 + 0.78; b.bar(x, y + 88, z, x + Math.sin(a) * 40, g0(x + Math.sin(a) * 40, z + Math.cos(a) * 40), z + Math.cos(a) * 40, 0.09, dark); } frame(x - 8, y, z + 8, -0.7, 0.7); b.box(-4, 4, -3, 3.4, -3, 3, C('#d8cdb6'), R.plain); }, mat);
    // The Kiln Stack: three bottle ovens at the foot of the tallest chimney in Ravelin.
    landmark(KILN.x, KILN.z, 0, b => { const { x, z } = KILN, y = g0(x, z), BR = C('#74473a'), IR = C('#2b2a2a'), band = C('#e2d6bf');
      for (const [a, s] of [[0.6, 1], [2.7, 0.86], [4.7, 0.94]]) { const X = x + Math.sin(a) * 10, Z = z + Math.cos(a) * 10, Y = g0(X, Z) - 1, p = [[6.4, 0], [6.9, 3], [6.8, 6.5], [5.9, 10.5], [4.4, 14.5], [3, 18], [2.3, 21], [2.6, 22.4], [2.1, 22.6]].map(q => [q[0] * s, q[1] * s]); for (let i = 0; i < p.length - 1; i++) b.lathe(X, Y, Z, [p[i], p[i + 1]], 16, i > 6 ? IR : BR, { ...R.blank, u0: 0, u1: 1.6 }); for (const [h, w] of [[3, 6.95], [6.5, 6.86], [10.5, 5.97], [14.5, 4.5]]) b.lathe(X, Y + h * s, Z, [[w * s, -0.16], [w * s, 0.16]], 16, IR); disc(X, Z, 5 * s, y + 14 * s); frame(X, Y + 1, Z, -0.7, 0.7); b.box(-1.2, 1.2, 0, 2.8, 5.9 * s, 7.3 * s, IR, R.plain, 31); b.box(-0.8, 0.8, 0.3, 2.2, 7.3 * s, 7.34 * s, C('#ffffff'), R.lampY, 1); }
      const w = 3.1, H = 72; frame(x, y, z, 0.6, 0.8); b.box(-4.4, 4.4, -2, 7, -4.4, 4.4, C('#7a4a3d'), { ...R.millw, u0: 0, u1: 0.25 }, 31); b.box(-4.7, 4.7, 7, 7.6, -4.7, 4.7, C('#b0a496'), R.plain, 31); const rad = h => lerp(w, 1.75, h / H); for (let h = 7; h < H; h += 5) b.lathe(x, y + h, z, [[rad(h), 0], [rad(h + 5), 5]], 12, h > 46 && h < 62 && (h / 5 | 0) % 2 ? band : C('#7d5145'), { ...R.blank, u0: 0, u1: 0.8 }); b.lathe(x, y + H, z, [[1.75, 0], [2.6, 1], [2.6, 2.6], [2.1, 2.8], [2, 4], [1.2, 4.02]], 12, C('#3c2a26')); for (const h of [40, H - 2]) for (const [nx, nz] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) { frame(x, y + h, z, nx, nz); b.box(-0.3, 0.3, 0, 0.6, rad(h), rad(h) + 0.5, C('#ffffff'), R.lampR, 31); } disc(x, z, 3, y + H); }, mat);
    // Signal Tower: a chequered watch tower over the northern wall, arms out, lamp lit.
    landmark(SIGNAL.x, SIGNAL.z, 0, b => { const { x, z } = SIGNAL, y = g0(x, z), n = World.nodes.R7, l = Math.hypot(n.x - x, n.z - z), nx = (n.x - x) / l, nz = (n.z - z) / l, STONE = C('#a99d90'), W1 = C('#efe6d2'), K1 = C('#1f2628'), H = 34; frame(x, y, z, nx, nz);
      b.box(-6.5, 6.5, -5, 4.5, -6.5, 6.5, STONE, { ...R.stone, u0: 0, u1: 1 }, 31); for (let i = 0; i < 10; i++) { const s = q => lerp(4.8, 3.7, q / 10); for (let k = 0; k < 4; k++) { const f = i / 10, h0 = 4.5 + i * (H - 4.5) / 10, h1 = h0 + (H - 4.5) / 10, a = s(i), c = s(i + 1), K = [[-1, 1, 1, 1], [1, 1, 1, -1], [1, -1, -1, -1], [-1, -1, -1, 1]][k]; b.lq(K[0] * a, h0, K[1] * a, K[2] * a, h0, K[3] * a, K[2] * c, h1, K[3] * c, K[0] * c, h1, K[1] * c, STONE, { ...R.stone, u0: f, u1: f + 0.7 }); } }
      for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) for (const [ax, az] of [[nx, nz], [nz, -nx], [-nx, -nz], [-nz, nx]]) { frame(x, y, z, ax, az); b.box(-4 + i * 2, -2 + i * 2, H + j * 2, H + 2 + j * 2, 3.8, 4, (i + j) % 2 ? W1 : K1, R.plain, 1); } frame(x, y, z, nx, nz); b.box(-4.9, 4.9, H + 6, H + 6.7, -4.9, 4.9, STONE, R.plain, 63); b.lathe(x, y + H + 6.7, z, [[2.7, 0], [2.7, 3.4]], 10, C('#ffffff'), R.lampW); b.lathe(x, y + H + 10.1, z, [[3.4, 0], [3, 0.8], [0.4, 3.4], [0.2, 4]], 10, C('#ffffff'), R.copper);
      b.bar(x, y + H + 13, z, x, y + H + 26, z, 0.4, K1); for (const [h, a, c] of [[23, 0.7, '#d8321f'], [19, -0.95, '#d8321f'], [15.5, 2.2, '#e8b400']]) { const p = [fx(0, 0.3), y + H + h, fz(0, 0.3)], q = [fx(Math.sin(a) * 5.5, 0.3), y + H + h + Math.cos(a) * 5.5, fz(Math.sin(a) * 5.5, 0.3)]; b.bar(...p, ...q, 0.9, C(c)); b.bar(lerp(p[0], q[0], 0.7), lerp(p[1], q[1], 0.7), lerp(p[2], q[2], 0.7), lerp(p[0], q[0], 0.82), lerp(p[1], q[1], 0.82), lerp(p[2], q[2], 0.82), 0.94, W1); } for (const h of [10, 20, 28]) b.box(-0.8, 0.8, h, h + 2.4, 3.9, 4.75, C('#ffffff'), R.lampW, 1); disc(x, z, 4.4, y + H + 8); halos.push([x, y + H + 8.4, z, 11]); }, mat);
    // Exchange Clock rises from the corner building on the north-west of its junction.
    landmark(0, 0, 0, b => { let x = -26, z = 124; while (wallAt(x + 5, z + 5) < 3.5) { x -= 0.5; z -= 0.5; } const y = g0(x, z); frame(x, y, z, 0, 1); const s = 4.6, h = 44, lim = C('#fff3da'); for (let f = 0; f < 11; f++) b.box(-s, s, f * 4 - (f ? 0 : 3), f * 4 + 4, -s, s, lim, { ...R.ashlar, u0: 0, u1: 0.375 }, 15); for (const [a, o] of [[-s, -s], [s, -s], [s, s], [-s, s]]) b.box(a - 0.7, a + 0.7, 0, h, o - 0.7, o + 0.7, stone, R.plain); b.box(-s - 1, s + 1, h, h + 1, -s - 1, s + 1, stone, R.plain, 63);
      b.box(-s - 0.3, s + 0.3, h + 1, h + 11, -s - 0.3, s + 0.3, lim); for (const [nx, nz] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) { frame(x, y, z, nx, nz); b.lq(-4, h + 2, s + 0.5, 4, h + 2, s + 0.5, 4, h + 10, s + 0.5, -4, h + 10, s + 0.5, C('#ffffff'), R.clock); } frame(x, y, z, 0, 1); b.box(-s - 1, s + 1, h + 11, h + 11.8, -s - 1, s + 1, stone, R.plain, 63); const t = s + 0.6; for (const [ax, ao, bx, bo] of [[-t, t, t, t], [t, t, t, -t], [t, -t, -t, -t], [-t, -t, -t, t]]) { b.lq(ax, h + 11.8, ao, bx, h + 11.8, bo, bx * 0.42, h + 17, bo * 0.42, ax * 0.42, h + 17, ao * 0.42, copper, R.copper); b.lq(ax * 0.42, h + 17, ao * 0.42, bx * 0.42, h + 17, bo * 0.42, bx * 0.34, h + 20, bo * 0.34, ax * 0.34, h + 20, ao * 0.34, lim); b.lq(ax * 0.46, h + 20, ao * 0.46, bx * 0.46, h + 20, bo * 0.46, 0, h + 32, 0, 0, h + 32, 0, copper, R.copper); }
      b.lathe(x, y + h + 31, z, [[0.2, 0], [0.2, 2], [0.5, 2.3], [0, 4.4]], 6, C('#d9b65c'), R.gloss); stand([[x - s, z - s], [x + s, z - s], [x + s, z + s], [x - s, z + s]], y + h + 12); }, mat);
  }
  function buildSolids() {
    const paints = ['#8c3b2a', '#2f5560', '#c08a2e', '#6d7a72', '#b9b1a0', '#3f6a52', '#7a2f2b', '#46565e'];
    for (const s of MAP.solids) {
      const y = g0(s.x, s.z), b = bin('base', s.x, s.z);
      if (s.kind === 'containers') { const long = s.w > s.d, L = long ? s.w : s.d, S = long ? s.d : s.w, nl = Math.max(1, Math.round(L / 12.4)), ns = Math.max(1, Math.round(S / 2.6)), nh = Math.max(1, Math.round(s.h / 2.7)), l = L / nl, w = S / ns, h = s.h / nh; frame(s.x, y, s.z, long ? 0 : 1, long ? 1 : 0);
        for (let i = 0; i < nl; i++) for (let j = 0; j < ns; j++) for (let k = 0; k < nh; k++) { if (k === nh - 1 && k > 1 && rnd() < 0.3) continue; const a = -L / 2 + i * l, o = -S / 2 + j * w; b.box(a + 0.04, a + l - 0.04, k * h, k * h + h - 0.05, o + 0.03, o + w - 0.03, C(pick(paints)), R.corr, 31); } stand([[s.x - s.w / 2, s.z - s.d / 2], [s.x + s.w / 2, s.z - s.d / 2], [s.x + s.w / 2, s.z + s.d / 2], [s.x - s.w / 2, s.z + s.d / 2]], y + s.h); }
      if (s.kind === 'chimney') {   // the yard stack: a painted plinth you can hit, and brick above it
        frame(s.x, y, s.z, 0, 1); const w = s.w / 2, BR = C('#7b5044'); b.box(-w, w, -1, 1.1, -w, w, C('#ffffff'), R.chev, 15); b.box(-w, w, 1.1, 7, -w, w, C('#a5897e'), { ...R.millw, u0: 0, u1: 0.5 }, 15); b.box(-w - 0.4, w + 0.4, 7, 7.8, -w - 0.4, w + 0.4, C('#b0a496'), R.plain, 31); for (const [nx, nz] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) { frame(s.x, y, s.z, nx, nz); b.lq(-5, 5, w + 0.05, 5, 5, w + 0.05, 5, 6.9, w + 0.05, -5, 6.9, w + 0.05, C('#c9b0a4'), R.ghost2); }
        for (let i = 0; i < 8; i++) { const f = i / 8, g = (i + 1) / 8, r0 = lerp(4.6, 2.5, f), r1 = lerp(4.6, 2.5, g); b.lathe(s.x, y, s.z, [[r0, lerp(7.8, s.h - 4, f)], [r1, lerp(7.8, s.h - 4, g)]], 12, BR, { ...R.blank, u0: 0, u1: 1 }); } b.lathe(s.x, y + s.h - 4, s.z, [[2.5, 0], [3.5, 1.1], [3.5, 2.6], [3, 2.9], [2.9, 4], [1.8, 4.02]], 12, C('#3c2a26')); disc(s.x, s.z, 4, y + s.h - 4); stand([[s.x - w, s.z - w], [s.x + w, s.z - w], [s.x + w, s.z + w], [s.x - w, s.z + w]], y + 8); }
      if (s.kind === 'crane') { crane(b, s.x, s.z, y, 2.6, s.w - 0.9, s.d - 0.9, s.h); frame(s.x, y, s.z, 0, 1); b.box(-s.w / 2, s.w / 2, 0, 0.9, -s.d / 2, s.d / 2, C('#ffffff'), R.chev, 31); }
      if (s.kind === 'fountain') { const lim = C('#d8ccb0'), w = s.w / 2; frame(s.x, y, s.z, 0, 1); b.box(-w, w, -0.5, 0.45, -w, w, C('#b9ad94'), R.stone); b.box(-w + 0.5, w - 0.5, 0.45, 1.1, -w + 0.5, w - 0.5, lim, R.plain); b.lathe(s.x, y, s.z, [[w - 1.2, 1.1], [w - 1.2, 1.75], [w - 1.9, 1.8], [w - 1.9, 1.3]], 24, lim); b.lathe(s.x, y + 1.45, s.z, [[w - 1.9, 0], [0, 0.01]], 24, C('#5c7a80'), R.water);
        b.lathe(s.x, y + 1.2, s.z, [[2, 0], [1.5, 0.8], [1, 1.6], [1, 2.6], [4.2, 3.3], [4.5, 3.7], [4, 3.72], [3.6, 3.5], [0, 3.51]], 16, lim); b.lathe(s.x, y + 4.7, s.z, [[0.9, 0], [0.6, 0.6], [0.6, 1.7], [2.1, 2.2], [2.3, 2.5], [0, 2.4]], 12, lim); b.lathe(s.x, y + 7.1, s.z, [[0.5, 0], [0.8, 0.5], [0.45, 1.3], [0.6, 2.1], [0.32, 2.5], [0.4, 2.9], [0, 3.3]], 10, C('#ffffff'), R.copper); for (const [r0, y0, y1, n] of [[4.25, 1.5, 4.85, 10], [2.2, 4.8, 7.1, 7]]) for (let i = 0; i < n; i++) { const a = i / n * TAU; b.bar(s.x + Math.sin(a) * r0, y + y1, s.z + Math.cos(a) * r0, s.x + Math.sin(a) * (r0 + 0.7), y + y0, s.z + Math.cos(a) * (r0 + 0.7), 0.13, C('#c6d6d8'), R.gloss); } stand([[s.x - 3, s.z - 3], [s.x + 3, s.z - 3], [s.x + 3, s.z + 3], [s.x - 3, s.z + 3]], y + 7); }
    }
    for (let x = 712; x < 1060; x += 50) { const z = 757, b = bin('base', x, z), w = 22; if (wallAt(x - w, z + 9) < 0.2 || wallAt(x + w, z + 9) < 0.2) continue; frame(x, 3.2, z, 0, 1); b.box(-w - 1, w + 1, -9, 0.05, -10, 10, C('#98978e')); const br = C('#ffffff'); for (const [a0, a1, o0, o1, k] of [[-w, w, 9, 9, 14], [w, -w, -9, -9, 14], [-w, -w, -9, 9, 5], [w, w, 9, -9, 5]]) { b.lq(a0, 0, o0, a1, 0, o1, a1, 4.6, o1, a0, 4.6, o0, br, { ...R.dockG, u0: 0, u1: k / 8 }); b.lq(a0, 4.6, o0, a1, 4.6, o1, a1, 8.4, o1, a0, 8.4, o0, br, { ...R.ware, u0: 0, u1: k / 8 }); } for (const [q, h0, p, h1, lit] of [[9.4, 8.2, 3, 11.4], [3, 11.4, 2.9, 13.4, 1], [2.9, 13.4, -2.9, 13.4], [-2.9, 13.4, -3, 11.4, 1], [-3, 11.4, -9.4, 8.2]]) b.lq(-w - 0.4, h0, q, w + 0.4, h0, q, w + 0.4, h1, p, -w - 0.4, h1, p, lit ? br : C('#e9eef0'), lit ? { ...R.office, u1: 14 / 8 } : { ...R.slate, u1: 5 }); for (const s of [-1, 1]) for (const [q, h0, p, h1] of [[-9, 8.4, 9, 8.4], [-3, 11.4, 3, 11.4]]) { const X = s * w, r = C('#86503d'), t = h0 > 9 ? 13.4 : 11.4, i = h0 > 9 ? 2.9 : 3; if (s > 0) b.lq(X, h0, p, X, h1, q, X, t, -i, X, t, i, r); else b.lq(X, h0, q, X, h1, p, X, t, i, X, t, -i, r); } stand([[x - w, z - 9], [x + w, z - 9], [x + w, z + 9], [x - w, z + 9]], 14); }
    for (let i = 0; i < 9; i++) { const x = 690 + i * 58, z = 967.5; if (wallAt(x, z) < 0.3) continue; const b = bin('mid', x, z), y = 3.2, D = C('#6f7b7d'); b.tube(x, z, y - 6, y + 21, 0.32, 0.18, 7, D); frame(x, y + 21, z, 0, -1); b.box(-1.6, 1.6, -0.2, 0.7, -0.15, 0.15, D, R.plain, 63); for (let k = -1; k < 2; k++) b.box(k - 0.38, k + 0.38, -0.1, 0.6, 0.15, 0.25, C('#ffffff'), R.lampW); }
    // A coaster tied up along the south quay.
    const x = 905, z = 990, b = bin('base', x, z), red = C('#7c3226'), hull = C('#2d3c42'), wh = C('#eee6d4'), half = 46, sec = [[-1, 0.55, 5.6], [-0.86, 1, 4.6], [0.6, 1, 4.6], [0.84, 0.72, 5.6], [1, 0.02, 7]]; frame(x, 0, z, 0, 1); for (let i = 0; i < 4; i++) { const [a, w, t] = sec[i], [c, v, u] = sec[i + 1], W = 7.4; for (const k of [1, -1]) { const q = (p, y, o) => [p * half, y, k * o * W], g = (p0, p1, p2, p3, col) => (k > 0 ? b.lq(...p0, ...p1, ...p2, ...p3, col) : b.lq(...p1, ...p0, ...p3, ...p2, col)); g(q(a, -1, w * 0.9), q(c, -1, v * 0.9), q(c, 1.2, v), q(a, 1.2, w), red); g(q(a, 1.2, w), q(c, 1.2, v), q(c, u, v), q(a, t, w), hull); } b.lq(a * half, t - 0.6, w * W, c * half, u - 0.6, v * W, c * half, u - 0.6, -v * W, a * half, t - 0.6, -w * W, C('#7d5c45')); } b.lq(-half, -1, -4, -half, -1, 4, -half, 5.6, 4, -half, 5.6, -4, hull);
    b.box(-42, -30, 4, 13, -5.4, 5.4, wh, R.hotel); b.box(-41, -31, 13, 16, -4.6, 4.6, wh, R.office); b.box(-41.4, -30.6, 16, 16.3, -5, 5, C('#c9bda4')); b.lathe(fx(-38, 0), 16, fz(-38, 0), [[1.8, 0], [1.6, 5]], 12, C('#b2402a')); for (const a of [-14, 2, 18]) { b.box(a - 6.5, a + 6.5, 4, 5.4, -5, 5, C('#56666a')); } for (const a of [-23, 26]) { b.bar(fx(a, 0), 4, fz(a, 0), fx(a, 0), 19, fz(a, 0), 0.6, C('#d39b2a')); b.bar(fx(a, 0), 7, fz(a, 0), fx(a + (a < 0 ? 12 : -12), 0), 17, fz(a + (a < 0 ? 12 : -12), 0), 0.35, C('#d39b2a')); }
  }
  // One raised drawbridge leaf. A runs up it from the hinge in metres, o across it, d is height above the deck. All that stands up is
  // outside the 11 m half width of the ramp; under the deck it is open to the water.
  function leaf(r) {
    const b = bin('base', r.x, r.z), d2 = bin('mid', r.x, r.z), LEN = r.len, W = r.w / 2, GREEN = C('#4f7a6f'), PALE = C('#6d9488'), DARK = C('#3b4a49'), STONE = C('#b9aaa0'), white = C('#ffffff'), rust = C('#6b5d50');
    frame(r.x, 0, r.z, -r.dz, r.dx);
    const X = (A, o) => fx(A - LEN / 2, o), Z = (A, o) => fz(A - LEN / 2, o), deck = A => g0(X(A, 0), Z(A, 0)) + r.h * A / LEN, P = (A, o, d) => [X(A, o), deck(A) + d, Z(A, o)];
    // A bar with sloping ends: [bottom, top] at either end. faces as in Batch.box, seen with A running to the right.
    const beam = (B2, A0, A1, o0, o1, [b0, t0], [b1, t1], c, q = R.plain, f = 63) => {
      if (f & 1) B2.quad(...P(A0, o1, b0), ...P(A1, o1, b1), ...P(A1, o1, t1), ...P(A0, o1, t0), c, q); if (f & 2) B2.quad(...P(A1, o0, b1), ...P(A0, o0, b0), ...P(A0, o0, t0), ...P(A1, o0, t1), c, q);
      if (f & 4) B2.quad(...P(A0, o0, b0), ...P(A0, o1, b0), ...P(A0, o1, t0), ...P(A0, o0, t0), c, R.plain); if (f & 8) B2.quad(...P(A1, o1, b1), ...P(A1, o0, b1), ...P(A1, o0, t1), ...P(A1, o1, t1), c, R.plain);
      if (f & 16) B2.quad(...P(A0, o1, t0), ...P(A1, o1, t1), ...P(A1, o0, t1), ...P(A0, o0, t0), c, R.plain); if (f & 32) B2.quad(...P(A0, o0, b0), ...P(A1, o0, b1), ...P(A1, o1, b1), ...P(A0, o1, b0), c, R.plain); };
    // A wheel standing on edge along the leaf.
    const drum = (A, d, o0, o1, R0, c) => { const n = 14, y = deck(A) + d, p = (i, o) => { const a = i / n * TAU; return [X(A + Math.cos(a) * R0, o), y + Math.sin(a) * R0, Z(A + Math.cos(a) * R0, o)]; }; for (let i = 0; i < n; i++) { b.quad(...p(i, o1), ...p(i + 1, o1), ...p(i + 1, o0), ...p(i, o0), c); for (const [o, s] of [[o1, 1], [o0, -1]]) { const m = [X(A, o), y, Z(A, o)]; if (s > 0) b.quad(...m, ...p(i, o), ...p(i + 1, o), ...p(i + 1, o), c); else b.quad(...m, ...p(i + 1, o), ...p(i, o), ...p(i, o), c); } } };
    // Deck: planks above, a thin plate below.
    const at = (A, o) => { const x = X(A, o), z = Z(A, o); return [x, g0(x, z) + r.h * A / LEN + 0.03, z]; };
    // The ground falls away by up to a metre at the verges and the wheels follow it, so the deck is laid in strips across.
    const OS = [-W, -9.5, -8, -4, 0, 4, 8, 9.5, W], under = (A, o) => { const p = at(A, o); p[1] -= 0.3; return p; };
    for (let i = 0; i < 10; i++) for (let j = 0; j < OS.length - 1; j++) { const a = i * 3, c = a + 3, o = OS[j], q = OS[j + 1]; b.quad(...at(a, q), ...at(c, q), ...at(c, o), ...at(a, o), C('#cdbca8'), R.wood); b.quad(...under(a, o), ...under(c, o), ...under(c, q), ...under(a, q), DARK); }
    // Chevrons and a bright lip, to be read from far away.
    const m = bin('marks', r.x, r.z), flat = (A0, A1, o0, o1, A2, A3, c) => { const u = (A, o) => { const p = at(A, o); p[1] += 0.05; return p; }; for (let k = 0; k < 4; k++) { const f = k / 4, g = f + 0.25, p = lerp(o0, o1, f), q = lerp(o0, o1, g); m.quad(...u(lerp(A0, A2, f), p), ...u(lerp(A0, A2, g), q), ...u(lerp(A1, A3, g), q), ...u(lerp(A1, A3, f), p), c); } };
    for (let i = 0; i < 3; i++) { const A = 3 + i * 8; flat(A + 4, A + 7, 0, 7.8, A, A + 3, C('#ffc400')); flat(A, A + 3, -7.8, 0, A + 4, A + 7, C('#ffc400')); } for (let i = 0; i < 8; i++) flat(28.4, 29.9, OS[i], OS[i + 1], 28.4, 29.9, i % 2 ? C('#f4efe6') : C('#cf3520'));
    // Floor steel: stringers along, cross beams every 3 m.
    for (const o of [-7.5, -3.75, 0, 3.75, 7.5]) beam(b, 9, LEN - 0.3, o - 0.13, o + 0.13, [-0.75, -0.28], [-0.75, -0.28], GREEN, R.plain, 35); for (let A = 10.5; A < LEN - 1; A += 3) { beam(b, A - 0.12, A + 0.12, -8, 8, [-1.5, -0.4], [-1.5, -0.4], PALE, R.plain, 44); for (const s of [-1, 1]) beam(b, A - 0.12, A + 0.12, s > 0 ? 8 : -W - 0.4, s > 0 ? W + 0.4 : -8, [-1.5, -1.2], [-1.5, -1.2], PALE, R.plain, 60); }
    for (let A = 10.5; A < LEN - 4; A += 6) for (const s of [-1, 1]) b.bar(...P(A, s * W, -1.4), ...P(A + 3, 0, -1.4), 0.14, GREEN), b.bar(...P(A + 3, 0, -1.4), ...P(A + 6, s * W, -1.4), 0.14, GREEN);
    // Riveted main girders, deepest at the hinge, with red and white boards inside them facing the road.
    const deep = A => -lerp(2.7, 1.75, clamp(A / LEN, 0, 1)); for (const s of [-1, 1]) { const g = (o0, o1) => (s > 0 ? [o0, o1] : [-o1, -o0]), [i0, i1] = g(W + 0.3, W + 0.55), [f0, f1] = g(W + 0.12, W + 0.73), [r0, r1] = g(W + 0.16, W + 0.26);
      for (let A = 0; A < LEN; A += 3) { beam(b, A, A + 3, i0, i1, [deep(A), 0.8], [deep(A + 3), 0.8], GREEN, R.rivet, 3); beam(d2, A + 0.04, A + 2.96, r0, r1, [0.12, 0.62], [0.12, 0.62], white, R.redw, 51); }
      beam(b, 0, LEN, f0, f1, [0.8, 0.9], [0.8, 0.9], PALE); beam(b, 0, LEN, f0, f1, [deep(0) - 0.1, deep(0)], [deep(LEN) - 0.1, deep(LEN)], PALE, R.plain, 47); beam(b, LEN - 0.3, LEN, i0, i1, [deep(LEN), 0.8], [deep(LEN), 0.8], PALE);
      // Hinge wheel, tail arm and the counterweight behind it, hung outside the parapet.
      const [h0, h1] = g(W + 0.75, W + 1.25), [w0, w1] = g(W + 0.95, W + 2.7); drum(1, -0.5, h0, h1, 1.7, PALE); drum(1, -0.5, g(W + 1.25, W + 1.5)[0], g(W + 1.25, W + 1.5)[1], 0.6, DARK);
      beam(b, -7, 1.5, h0, h1, [-0.6, 0.9], [-1.3, 0.7], GREEN, R.rivet); beam(b, -9, -4.6, w0, w1, [-1.6, 1.9], [-1.6, 1.9], C('#a7a69e')); beam(b, -9.02, -4.58, w0 - 0.02, w1 + 0.02, [1.3, 1.75], [1.3, 1.75], white, R.chev, 3);
      // Warning lamps at the tip and halfway.
      for (const A of [LEN - 0.35, LEN / 2]) { const [l0, l1] = g(W + 0.3, W + 0.56); beam(d2, A - 0.05, A + 0.05, (l0 + l1) / 2 - 0.05, (l0 + l1) / 2 + 0.05, [0.9, 1.3], [0.9, 1.3], DARK); beam(d2, A - 0.15, A + 0.15, l0, l1, [1.3, 1.62], [1.3, 1.62], white, R.lampR, 63); } }
    // End face: a cross girder with striped boards and lamps; daylight below it.
    beam(b, LEN - 0.25, LEN, -W - 0.3, W + 0.3, [-1.75, -1.3], [-1.75, -1.3], GREEN); for (let j = 0; j < OS.length - 1; j++) { const e = (o, d) => { const p = at(LEN, o); p[1] += d; return p; }, o0 = OS[j], o1 = OS[j + 1], uu = { ...R.redw, u1: lerp(R.redw.u0, R.redw.u1, Math.min(1, (o1 - o0) / 3)) }, f = (o, y) => { const p = P(LEN, o, y); return p; }; b.quad(...f(o1, -1.35), ...f(o0, -1.35), ...e(o0, -0.02), ...e(o1, -0.02), GREEN); const n = (p) => { p[0] += r.dx * 0.03; p[2] += r.dz * 0.03; return p; }; b.quad(...n(e(o1, -0.58)), ...n(e(o0, -0.58)), ...n(e(o0, -0.04)), ...n(e(o1, -0.04)), white, uu); } for (const o of [-7.4, 0, 7.4]) beam(d2, LEN, LEN + 0.16, o - 0.16, o + 0.16, [-1.68, -1.4], [-1.68, -1.4], white, R.lampR, 63);
    // The causeway stops in a dressed stone abutment.
    const E = CUT + 3, course = { ...R.stone, u0: 0.1, u1: 0.33 }, land = o => g0(X(CUT, o), Z(CUT, o)); for (let o = -33; o < 33; o += 3) { const h0 = land(o) + 0.06, h1 = land(o + 3) + 0.06, u = (A, q, y) => [X(A, q), y, Z(A, q)]; if (Math.max(h0, h1) < -2) continue; b.quad(...u(CUT - 3.4, o + 3, h1), ...u(E, o + 3, h1), ...u(E, o, h0), ...u(CUT - 3.4, o, h0), STONE); for (let k = 0; k < 7; k++) { const a = h0 - k * 1.5, c = h1 - k * 1.5; if (Math.max(a, c) < -1.5) break; b.quad(...u(E, o + 3, c - 1.5), ...u(E, o, a - 1.5), ...u(E, o, a), ...u(E, o + 3, c), k ? STONE : C('#cdbfb2'), course); } }
    // A pier in the stream with rounded cutwaters, and struts up to the leaf.
    const top2 = deck(0) - 1.7, A = 16.5; for (let y = top2; y > -2; y -= 1.5) { const c = y < 2 ? C('#7d8068') : STONE, p = (a, o, h) => [X(A + a, o), h, Z(A + a, o)]; for (const s of [-1, 1]) for (let o = -10; o < 10; o += 5) { const a0 = s > 0 ? o + 5 : o, a1 = s > 0 ? o : o + 5; b.quad(...p(s * 1.7, a0, y - 1.5), ...p(s * 1.7, a1, y - 1.5), ...p(s * 1.7, a1, y), ...p(s * 1.7, a0, y), c, { ...R.stone, u0: 0.2, u1: 0.58 }); } for (const o of [-10, 10]) b.lathe(X(A, o), y - 1.5, Z(A, o), [[1.7, 0], [1.7, 1.5]], 12, c, { ...R.stone, u0: 0, u1: 0.8 }); }
    const cap = [[-2, -10], [2, -10], [2, 10], [-2, 10]].map(([a, o]) => [X(A + a, o), Z(A + a, o)]); b.poly(cap, top2 + 0.35, C('#cdbfb2')); for (const o of [-10, 10]) b.lathe(X(A, o), top2, Z(A, o), [[2, 0], [2, 0.35], [0, 0.36]], 12, C('#cdbfb2')); for (const s of [-1, 1]) { const p = (o, h) => [X(A + 2 * s, o), h, Z(A + 2 * s, o)]; b.quad(...p(s * 10, top2), ...p(-s * 10, top2), ...p(-s * 10, top2 + 0.35), ...p(s * 10, top2 + 0.35), C('#cdbfb2')); }
    for (const o of [-9, -3, 3, 9]) for (const s of [-5.5, 0.6, 6]) b.bar(X(A, o), top2 + 0.3, Z(A, o), ...P(A + s, o, -1.45), 0.34, PALE);
    // Timber dolphins mark the channel, one lamp each: red to the left coming in, green to the right.
    for (const s of [-1, 1]) { const x = X(LEN + 3, s * 14), z = Z(LEN + 3, s * 14); for (let k = 0; k < 4; k++) { const a = k * TAU / 4 + 0.4; b.bar(x + Math.sin(a) * 1.5, -3, z + Math.cos(a) * 1.5, x + Math.sin(a) * 0.45, 3.3, z + Math.cos(a) * 0.45, 0.5, rust, R.plain); } b.tube(x, z, 2.2, 2.9, 0.95, 0.95, 8, C('#2f3a38'), R.plain); b.tube(x, z, 2.9, 4.3, 0.09, 0.09, 6, DARK, R.plain); frame(x, 4.3, z, 0, 1); b.box(-0.2, 0.2, 0, 0.45, -0.2, 0.2, s > 0 ? white : C('#5affb0'), s > 0 ? R.lampR : R.lampW, 63, s > 0 ? R.lampR : R.lampW); frame(r.x, 0, r.z, -r.dz, r.dx); }
    // Control towers behind the hinge.
    for (const q of [-1, 1]) { const x = X(0, q * (W + 5.4)), z = Z(0, q * (W + 5.4)); frame(x, r.y0, z, -r.dx, -r.dz); for (let h = 9; h > -9; h -= 1.6) b.box(-2.6, 2.6, h - 1.6, h, -2.6, 2.6, C('#cfc0b3'), { ...R.stone, u0: 0, u1: 0.4 }, 15); b.box(-2.1, 2.1, 4.2, 7.6, 2.6, 2.7, white, { ...R.ashlar, u1: 0.25 }, 1); b.box(-3, 3, 9, 9.6, -3, 3, C('#e0d5bd'), R.plain, 63); for (const [ax, ao, bx, bo] of [[-3, 3, 3, 3], [3, 3, 3, -3], [3, -3, -3, -3], [-3, -3, -3, 3]]) b.lq(ax, 9.6, ao, bx, 9.6, bo, 0, 13.4, 0, 0, 13.4, 0, white, R.copper); b.box(-0.35, 0.35, 2.4, 3.1, 2.6, 3, white, R.lampR); frame(r.x, 0, r.z, -r.dz, r.dx); }
  }
  function buildRamps() {
    for (const r of World.ramps) {
      if (r.kind === 'bridge') { leaf(r); continue; }
      const b = bin('base', r.x, r.z), y = r.y0, L = r.len / 2, W = r.w / 2, gy = (a, o) => g0(fx(a, o), fz(a, o)), up = o => gy(o, 0);
      frame(r.x, 0, r.z, -r.dz, r.dx); const g = [-1, 1].map(k => [-1, 1].map(q => g0(r.x + r.dx * L * k - r.dz * W * q, r.z + r.dz * L * k + r.dx * W * q)));   // a = along the ramp
      const at = (f, q) => { const x = r.x + r.dx * L * f - r.dz * W * q, z = r.z + r.dz * L * f + r.dx * W * q; return [x, g0(x, z) + r.h * (f + 1) / 2 + 0.03, z]; }, foot = (f, q) => { const p = at(f, q); return [p[0], g0(p[0], p[2]) - 0.5, p[2]]; };
      const deck = r.kind === 'steel' ? [C('#8d9a9c'), R.steel] : [C('#d8b98c'), R.wood], n = 8; for (let i = 0; i < n; i++) { const a = -1 + 2 * i / n, c = -1 + 2 * (i + 1) / n; b.quad(...at(a, -1), ...at(a, 1), ...at(c, 1), ...at(c, -1), deck[0], deck[1]); b.quad(...foot(a, 1), ...foot(c, 1), ...at(c, 1), ...at(a, 1), C('#ffffff'), R.chev); b.quad(...foot(c, -1), ...foot(a, -1), ...at(a, -1), ...at(c, -1), C('#ffffff'), R.chev); }
      b.quad(...foot(1, 1), ...foot(1, -1), ...at(1, -1), ...at(1, 1), C('#37474a'));
      // Chevrons up the deck and a bright lip, to be read from far away.
      const lift = p => [p[0], p[1] + 0.04, p[2]], m = bin('marks', r.x, r.z), cols = [C('#ffc400'), C('#14171a')]; for (let i = 0; i < 3; i++) { const f = -0.85 + i * 0.5, t = 0.22; m.quad(...lift(at(f + 0.3, 0)), ...lift(at(f, 0.8)), ...lift(at(f + t, 0.8)), ...lift(at(f + 0.3 + t, 0)), cols[0]); m.quad(...lift(at(f, -0.8)), ...lift(at(f + 0.3, 0)), ...lift(at(f + 0.3 + t, 0)), ...lift(at(f + t, -0.8)), cols[0]); }
      for (let i = 0; i < 10; i++) m.quad(...lift(at(0.9, -1 + i / 5)), ...lift(at(0.9, -0.8 + i / 5)), ...lift(at(1, -0.8 + i / 5)), ...lift(at(1, -1 + i / 5)), cols[i % 2]);
    }
  }

  // ---- things to smash ------------------------------------------------------------------------------------------------------------
  // They live in one mesh per chunk. Hiding one collapses its own vertices to a point, so it costs no draw calls and no rebuild.
  const smashables = new Map();
  const breakable = (kind, item, fn) => { const k = chunkOf(item.x, item.z), b = bin('smash', item.x, item.z), n = b.n; fn(b, item); smashables.set(kind + ':' + item.id, { kind, x: item.x, z: item.z, k, n, c: b.n - n, off: false, gone: false, cleared: false }); };
  function buildSmash() {
    const IRON = C('#2a3335'), WOOD = C('#b98f5e'), white = C('#ffffff');
    const PROP = {
      bin: b => { b.lathe(F.x, F.y, F.z, [[0.3, 0], [0.34, 0.8], [0.38, 0.86], [0.3, 1.02], [0, 1.1]], 9, C('#24443d'), R.gloss); b.lathe(F.x, F.y + 0.5, F.z, [[0.34, 0], [0.35, 0.07]], 9, C('#d9b65c')); },
      bollard: b => b.lathe(F.x, F.y, F.z, [[0.17, 0], [0.13, 0.12], [0.11, 0.75], [0.16, 0.8], [0.12, 0.95], [0, 1.05]], 8, IRON, R.gloss),
      planter: b => { b.box(-0.6, 0.6, 0, 0.55, -0.4, 0.4, C('#b3a68c'), R.stone); for (let i = 0; i < 7; i++) { const a = i * 2.4, r = i ? 0.3 : 0; b.lathe(fx(Math.cos(a) * r * 1.4, Math.sin(a) * r * 0.6), F.y + 0.5, fz(Math.cos(a) * r * 1.4, Math.sin(a) * r * 0.6), [[0.12, 0], [0.24, 0.2], [0.12, 0.42], [0, 0.5]], 5, C(i % 3 ? '#4c5c2c' : '#b2452f')); } },
      table: b => { b.lathe(F.x, F.y, F.z, [[0.3, 0], [0.05, 0.06], [0.05, 0.7], [0.5, 0.72], [0.5, 0.76], [0, 0.77]], 10, C('#d8cfbb')); b.bar(F.x, F.y + 0.7, F.z, F.x, F.y + 2.3, F.z, 0.05, IRON); b.lathe(F.x, F.y + 2, F.z, [[1.25, 0], [0, 0.5]], 8, C(pick(['#c8452b', '#e6dabd', '#2f5a52']))); b.lathe(F.x, F.y + 1.98, F.z, [[0, 0.5], [1.25, 0]], 8, C('#8b8472')); for (const a of [-0.8, 0.8]) { b.box(a - 0.2, a + 0.2, 0.42, 0.47, -0.2, 0.2, IRON); b.box(a + (a > 0 ? 0.17 : -0.2), a + (a > 0 ? 0.2 : -0.17), 0.45, 0.9, -0.2, 0.2, IRON); for (const q of [-0.17, 0.17]) b.box(a - 0.17, a - 0.14, 0, 0.42, q - 0.02, q + 0.02, IRON); } },
      sign: b => { const c = C(pick(['#1f2b2c', '#5a2420', '#27505a'])); b.lq(-0.35, 0, 0.3, 0.35, 0, 0.3, 0.3, 1.1, 0.04, -0.3, 1.1, 0.04, c); b.lq(0.35, 0, -0.3, -0.35, 0, -0.3, -0.3, 1.1, -0.04, 0.3, 1.1, -0.04, c); b.lq(-0.35, 0, -0.3, -0.35, 0, 0.3, -0.3, 1.1, 0.04, -0.3, 1.1, -0.04, WOOD); b.lq(0.35, 0, 0.3, 0.35, 0, -0.3, 0.3, 1.1, -0.04, 0.3, 1.1, 0.04, WOOD); b.lq(-0.24, 0.35, 0.235, 0.24, 0.35, 0.235, 0.21, 0.9, 0.105, -0.21, 0.9, 0.105, C('#e8dcc0')); },
      cone: b => { b.box(-0.25, 0.25, 0, 0.06, -0.25, 0.25, C('#c43a1c')); b.lathe(F.x, F.y + 0.05, F.z, [[0.2, 0], [0.135, 0.3]], 8, C('#e0502a')); b.lathe(F.x, F.y + 0.35, F.z, [[0.135, 0], [0.09, 0.2]], 8, white); b.lathe(F.x, F.y + 0.55, F.z, [[0.09, 0], [0.04, 0.22], [0, 0.23]], 8, C('#e0502a')); },
      crate: b => { b.box(-0.45, 0.45, 0, 0.6, -0.35, 0.35, WOOD, R.wood); b.box(-0.36, 0.44, 0.6, 1.1, -0.3, 0.32, C('#cfa56e'), R.wood); b.box(-0.3, 0.38, 1.1, 1.13, -0.22, 0.25, C('#c96a2c')); },
      bench: b => { for (let i = 0; i < 3; i++) b.box(-0.9, 0.9, 0.42, 0.47, -0.25 + i * 0.17, -0.12 + i * 0.17, WOOD); for (let i = 0; i < 2; i++) b.box(-0.9, 0.9, 0.6 + i * 0.18, 0.72 + i * 0.18, -0.32, -0.28, WOOD, R.plain, 63); for (const a of [-0.75, 0.75]) { b.box(a - 0.04, a + 0.04, 0, 0.42, -0.28, 0.24, IRON); b.box(a - 0.04, a + 0.04, 0.42, 0.92, -0.36, -0.31, IRON, R.plain, 63); } },
    };
    for (const p of World.props) breakable('prop', p, b => { frame(p.x, g0(p.x, p.z), p.z, Math.sin(p.yaw), Math.cos(p.yaw)); PROP[p.kind](b); });
    for (const s of World.snitches) breakable('snitch', s, b => { frame(s.x, g0(s.x, s.z), s.z, Math.sin(s.yaw), Math.cos(s.yaw)); const Y = C('#ffc400'); b.box(-0.3, 0.3, 0, 0.12, -0.3, 0.3, C('#6f7879')); b.tube(F.x, F.z, F.y, F.y + 2.1, 0.11, 0.09, 8, C('#7f8b8c')); b.box(-0.42, 0.42, 2.05, 3.05, -0.38, 0.38, Y, R.gloss, 63); b.box(-0.48, 0.48, 3.05, 3.14, -0.44, 0.55, C('#14171a'), R.plain, 63); b.box(-0.32, 0.32, 2.5, 2.95, 0.38, 0.4, C('#14171a')); b.lathe(F.x, F.y, F.z, [[0, 0]], 3, Y); b.box(-0.2, 0.2, 2.56, 2.88, 0.4, 0.46, C('#9fb4bb'), R.water); b.box(-0.3, 0.3, 2.18, 2.42, 0.38, 0.41, white, R.lampY); b.box(-0.42, 0.42, 2.05, 2.16, 0.385, 0.4, white, R.chev, 1); });
    World.gates.forEach((g, i) => breakable('gate', g, b => { frame(g.x, g0(g.x, g.z), g.z, Math.sin(g.yaw), Math.cos(g.yaw)); const w = g.w / 2 - 0.25, n = 3; for (let k = 0; k < n; k++) { const a0 = lerp(-w, w, k / n) + 0.1, a1 = lerp(-w, w, (k + 1) / n) - 0.1; for (const [y0, y1] of [[0.95, 1.3], [0.42, 0.72]]) b.box(a0, a1, y0, y1, -0.05, 0.05, white, R.redw, 63); for (const a of [a0 + 0.3, a1 - 0.3]) { b.box(a - 0.05, a + 0.05, 0, 1.36, -0.12, -0.05, C('#d8cfbb'), R.plain, 15); b.box(a - 0.05, a + 0.05, 0, 0.1, -0.55, 0.55, C('#5c5a52'), R.plain, 31); } for (const a of [a0 + 0.3, a1 - 0.3]) b.box(a - 0.1, a + 0.1, 1.36, 1.6, -0.08, 0.08, white, R.lampY, 31, R.lampY); } b.box(-1.3, 1.3, 1.42, 2.1, -0.04, 0.04, white, R.redw, 63); }));
    World.boards.forEach((o, i) => breakable('board', o, b => { frame(o.x, o.y, o.z, -Math.sin(o.yaw), -Math.cos(o.yaw)); const w = o.w / 2, h = o.h / 2, gr = g0(o.x, o.z) - o.y; b.lq(-w, -h, 0.07, w, -h, 0.07, w, h, 0.07, -w, h, 0.07, white, R['ad' + i % 5]); b.box(-w, w, -h, h, -0.06, 0.06, WOOD, R.wood, 30); b.box(-w - 0.1, w + 0.1, h, h + 0.12, -0.12, 0.14, C('#39332a'), R.plain, 63); b.box(-w - 0.1, w + 0.1, -h - 0.12, -h, -0.12, 0.14, C('#39332a'), R.plain, 63); for (const a of [-w + 0.3, w - 0.3]) { b.box(a - 0.07, a + 0.07, gr, h, -0.2, -0.06, C('#4d4437'), R.plain, 15); b.bar(fx(a, -1.6), F.y + gr, fz(a, -1.6), fx(a, -0.13), F.y, fz(a, -0.13), 0.09, C('#4d4437')); } for (let k = -1; k < 2; k++) { b.bar(fx(k * w * 0.6, 0), F.y + h, fz(k * w * 0.6, 0), fx(k * w * 0.6, 0.9), F.y + h + 0.35, fz(k * w * 0.6, 0.9), 0.05, IRON); b.box(k * w * 0.6 - 0.18, k * w * 0.6 + 0.18, h + 0.24, h + 0.34, 0.75, 1, white, R.lampW, 63, R.lampW); } }));
  }
  function setHidden(key, hide) {
    const s = smashables.get(key); if (s) { s.gone = hide; refresh(s); }
  }
  function refresh(s) {   // out of sight while broken, or while a circuit needs the road
    const hide = s.gone || s.cleared; if (s.off === hide) return; s.off = hide; const a = chunks.smash[s.k].geometry.attributes.position, A = a.array, i0 = s.n * 3, n = s.c * 3;
    if (hide) { s.keep = s.keep || A.slice(i0, i0 + n); for (let i = 0; i < n; i++) A[i0 + i] = s.keep[i % 3]; } else A.set(s.keep, i0);
    a.addUpdateRange(i0, n); a.needsUpdate = true;
  }
  const smash = (kind, id) => setHidden(kind + ':' + id, true);
  function restore(kind, id) { if (id !== undefined) return setHidden(kind + ':' + id, false); for (const key of smashables.keys()) if (!kind || key.startsWith(kind + ':')) setHidden(key, false); }

  // Rounds the 2 m steps off a shadow's edge.
  function soften(a) { const b = a.slice(); for (let j = 1; j < WZ - 1; j++) for (let i = 1, c = j * WX + 1; i < WX - 1; i++, c++) a[c] = (b[c] * 4 + (b[c - 1] + b[c + 1] + b[c - WX] + b[c + WX]) * 2 + b[c - WX - 1] + b[c - WX + 1] + b[c + WX - 1] + b[c + WX + 1]) / 16; }
  // ---- baked height field --------------------------------------------------------------------------------------------------------------
  function bake() {
    const n = WX * WZ, sh = new Float32Array(n), dx = sunDir.x, dz = sunDir.z, k = dz / -dx, drop = WS * Math.hypot(1, k) * Math.tan(EL);   // the sun is in the west, so shadows are swept eastward one column at a time
    for (let i = 0; i < WX; i++) for (let j = 0; j < WZ; j++) { const c = i + j * WX; let h = top[c]; if (i > 0) { const a = c - 1, b = j < WZ - 1 ? a + WX : a, up = sh[a] * (1 - k) + sh[b] * k - drop; if (up > h) h = up; } sh[c] = h; }
    // Sky light: average height around a point, from two box blurs.
    soften(sh); let src = top, dst = new Float32Array(n); const r = 5, w = 2 * r + 1, buf = new Float32Array(n);
    for (let p = 0; p < 2; p++) { for (let j = 0; j < WZ; j++) { let s = 0; const o = j * WX; for (let i = -r; i <= r; i++) s += src[o + clamp(i, 0, WX - 1)]; for (let i = 0; i < WX; i++) { buf[o + i] = s / w; s += src[o + Math.min(WX - 1, i + r + 1)] - src[o + Math.max(0, i - r)]; } }
      for (let i = 0; i < WX; i++) { let s = 0; for (let j = -r; j <= r; j++) s += buf[i + clamp(j, 0, WZ - 1) * WX]; for (let j = 0; j < WZ; j++) { dst[i + j * WX] = s / w; s += buf[i + Math.min(WZ - 1, j + r + 1) * WX] - buf[i + Math.max(0, j - r) * WX]; } } src = dst; if (!p) dst = new Float32Array(n); }
    // Light on the ground under every lamp.
    const glow = new Float32Array(n); for (const [x, z, p] of pools) { const i0 = Math.round((x - B.x0) / WS), j0 = Math.round((z - B.z0) / WS); for (let j = Math.max(0, j0 - 9); j <= Math.min(WZ - 1, j0 + 9); j++) for (let i = Math.max(0, i0 - 9); i <= Math.min(WX - 1, i0 + 9); i++) { const a = B.x0 + i * WS - x, c = B.z0 + j * WS - z; glow[i + j * WX] += p * Math.exp(-(a * a + c * c) / 60); } }
    // Half floats through a table: heights run from -20 to 190 in 5 cm steps.
    const T = new Uint16Array(4201), q = v => T[clamp(Math.round((v + 20) * 20), 0, 4200)]; for (let i = 0; i < 4201; i++) T[i] = THREE.DataUtils.toHalfFloat(i / 20 - 20);
    const tex = fn => { const d = new Uint16Array(n * 4); fn(d); const t = new THREE.DataTexture(d, WX, WZ, THREE.RGBAFormat, THREE.HalfFloatType); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
    U.shade.value = tex(d => { for (let i = 0, o = 0; i < n; i++, o += 4) { d[o] = q(sh[i]); d[o + 1] = q(src[i]); d[o + 2] = q(top[i]); d[o + 3] = q(glow[i]); } });
    const one = q(1), fine = new Uint16Array(8001), f = v => fine[clamp(Math.round((v + 20) * 160), 0, 8000)]; for (let i = 0; i < 8001; i++) fine[i] = THREE.DataUtils.toHalfFloat(i / 160 - 20);
    U.field.value = tex(d => { for (let i = 0, o = 0; i < n; i++, o += 4) { const q2 = cls[i]; d[o] = f(road[i]); d[o + 1] = q2 === 5 ? one : 0; d[o + 2] = q2 === 2 || q2 === 5 ? one : 0; d[o + 3] = f(World.outline[i]); }
      { const l = MAP.lots.find(o => o.kind === 'docks'), half = q(0.5); for (let z = l.z - l.d / 2 - 4; z <= l.z + l.d / 2 + 4; z += WS) for (let x = l.x - l.w / 2 - 4; x <= l.x + l.w / 2 + 4; x += WS) if (roadAt(x, z) > 0.3) d[cellAt(x, z) * 4 + 1] = half; }
      for (const l of MAP.lots) if (l.kind !== 'docks') for (let z = l.z - l.d / 2; z <= l.z + l.d / 2; z += WS) for (let x = l.x - l.w / 2; x <= l.x + l.w / 2; x += WS) if (roadAt(x, z) > 0.3) d[cellAt(x, z) * 4 + 1] = one; });
  }

  // ---- sky and sea ---------------------------------------------------------------------------------------------------------------------------
  function buildSky() {
    // Drawn once into a cube: broken cloud lit from below, the sun's glow, headlands along the horizon.
    const mat = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, uniforms: { disc: { value: 1 } }, vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: `
      varying vec3 d; uniform float disc; ${AIR}
      float hash(vec2 p){ uvec2 q = uvec2(ivec2(p)); uint h = q.x * 374761393u + q.y * 668265263u; h = (h ^ (h >> 13)) * 1274126177u; return float((h ^ (h >> 16)) & 65535u) / 65535.; }   // whole numbers: float hashes tear at cell edges
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
      float fbm(vec2 p){ float s = 0., a = .5; for (int i = 0; i < 7; i++) { s += a * vn(p); p = mat2(1.6,1.2,-1.2,1.6) * p + 3.1; a *= .5; } return s; }
      float cloud(vec2 p){ float w = fbm(p * .7 + 9.); return smoothstep(.46, .74, fbm(p + w * 1.1) * .8 + w * .28); }
      float ridge(vec3 v, float k, float s){ vec2 a = normalize(v.xz); return (fbm(a * k + s) - .32) * .13; }
      void main(){
        vec3 v = normalize(d); vec3 c = skyBase(v); float y = max(v.y, 0.), g = max(dot(v, SUN), 0.);
        c += disc * (vec3(14.,8.,3.4) * smoothstep(.9996, .99997, g) + vec3(2.4,1.2,.45) * pow(g, 1400.) + vec3(.8,.36,.12) * pow(g, 160.));
        vec2 p = v.xz / (y + .1) * vec2(1.05, 1.3); float m = cloud(p) * smoothstep(.015, .12, y), up = cloud(p + normalize(SUN.xz) * .22), s = sunSide(v);
        vec3 dark = mix(vec3(.085,.145,.175), vec3(.27,.2,.165), s*s), lit = mix(vec3(.36,.345,.31), vec3(1.8,.82,.3), pow(s, 2.5));
        vec3 cl = mix(dark, lit, clamp(1. - up * 1.15 + pow(g, 5.) * .6, 0., 1.) * mix(.65, 1., smoothstep(.75, .08, y)));
        c = mix(c, cl, m * .93);
        float streak = smoothstep(.5, .8, fbm(vec2(dot(normalize(v.xz), vec2(3.1, 4.3)), y * 60.))) * smoothstep(.02, .06, y) * smoothstep(.22, .1, y); c = mix(c, c * .72 + vec3(.2,.1,.05) * s, streak * .7);
        // headlands: far ones to the north-west and south-east, nothing out to sea
        float mask = max(smoothstep(.35, 1., -v.z), smoothstep(.45, .95, v.x)), h1 = ridge(v, 4., 21.) * mask * 1.25, h2 = ridge(v, 7., 47.) * mask * .8;
        c = mix(c, haze(v) * .74 + vec3(0.,.012,.02), smoothstep(-.0012, .0012, h1 - v.y) * .8); c = mix(c, haze(v) * .56 + vec3(0.,.014,.022), smoothstep(-.0012, .0012, h2 - v.y) * .85);
        c = mix(haze(v), c, smoothstep(-.002, .02, v.y)); gl_FragColor = vec4(c, 1.);
      }` });
    const s = new THREE.Scene(), box = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), mat); s.add(box);
    const shoot = size => { const rt = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.LinearFilter }), cam = new THREE.CubeCamera(0.1, 100, rt); cam.update(renderer, s); return rt; };
    const sky = shoot(1024); mat.uniforms.disc.value = 0; const soft = shoot(256), pm = new THREE.PMREMGenerator(renderer), env = pm.fromCubemap(soft.texture); pm.dispose(); soft.dispose(); mat.dispose(); box.geometry.dispose();
    scene.background = sky.texture; scene.environment = env.texture;
  }
  let sea;
  function buildSea() {
    const m = new THREE.ShaderMaterial({ fog: true, uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uTiles: U.tiles, uTime: U.time }, vertexShader: `
      #include <common>
      #include <fog_pars_vertex>
      varying vec3 vP; void main(){ vec4 w = modelMatrix * vec4(position, 1.); vP = w.xyz; vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
      }`, fragmentShader: `
      #include <common>
      #include <fog_pars_fragment>
      uniform highp sampler2DArray uTiles; uniform float uTime; varying vec3 vP;
      void main(){
        vec3 v = normalize(vFogDir); float dist = length(vFogDir); vec2 p = vP.xz;
        vec4 a = texture(uTiles, vec3(p / 23. + vec2(.021,-.013) * uTime, 4.)), b = texture(uTiles, vec3(p.yx / 61. + vec2(-.008,.011) * uTime, 4.)), c = texture(uTiles, vec3(p / 240. + .003 * uTime, 4.));
        vec2 s = (a.rg - .5) * .5 + (b.rg - .5) * .6 + (c.rg - .5) * .5; s *= mix(1., .35, smoothstep(60., 900., dist));
        vec3 n = normalize(vec3(s.x, 1., s.y)), r = reflect(v, n); r.y = abs(r.y); float f = .02 + .98 * pow(1. - max(dot(-v, n), 0.), 5.);
        vec3 deep = mix(vec3(.012,.04,.048), vec3(.03,.075,.075), c.b), col = mix(deep, skyBase(r) * .85, min(f, .75));
        float g = max(dot(r, SUN), 0.); col += vec3(1.,.6,.3) * (pow(g, 260.) * 7. + pow(g, 40.) * .35);
        col += vec3(.35,.38,.38) * smoothstep(.72, .86, a.a * .6 + b.a * .5) * .22 * smoothstep(500., 60., dist);
        gl_FragColor = vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }` });
    sea = new THREE.Mesh(new THREE.CircleGeometry(6000, 48).rotateX(-Math.PI / 2), m); sea.renderOrder = 2; sea.frustumCulled = false; sea.name = 'sea'; scene.add(sea);
  }

  // ---- putting it together ---------------------------------------------------------------------------------------------------------------------
  const chunks = {}, live = [];
  function addMesh(g, mat, tier, k) {
    const m = new THREE.Mesh(g, mat), s = g.boundingSphere; m.name = tier; m.matrixAutoUpdate = false; m.receiveShadow = tier !== 'leaf'; m.castShadow = tier === 'base' || tier === 'mid' || tier === 'detail' || tier === 'smash' || tier === 'leaf'; if (tier === 'wear') m.renderOrder = 1;
    (chunks[tier] = chunks[tier] || [])[k] = m; live.push({ m, x: s.center.x, z: s.center.z, r: Math.min(s.radius, 190), tier }); scene.add(m);
  }
  function build(sc, rd, quality = 'medium') {
    const t0 = performance.now(), lap = {}; let tl = t0; const mark = n => { const t = performance.now(); lap[n] = Math.round(t - tl); tl = t; };
    scene = sc; renderer = rd; patchFog(); for (const t of TIERS) bins[t] = [];
    scene.fog = new THREE.FogExp2(fogColor, 0.0015); buildSky(); mark('sky');
    const A = paintAtlas(), leaves = paintLeaves(), wearTex = paintWear(); mark('atlas'); U.tiles.value = paintTiles(); mark('tiles'); survey(); mark('survey');
    const solid = { map: A.map, roughnessMap: A.orm, metalnessMap: A.orm, bumpMap: A.orm, bumpScale: 1.6, emissiveMap: A.glow, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 1.5, envMapIntensity: 1.7, roughness: 1, metalness: 1, vertexColors: true };
    const cityMat = shade(new THREE.MeshStandardMaterial(solid)), farMat = shade(new THREE.MeshStandardMaterial({ ...solid })); farMat.defines.FOGK = '0.5'; cityM = { near: cityMat, far: farMat }; paintM = shade(new THREE.MeshStandardMaterial({ ...solid, bumpScale: 0, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -9 }));
    const markMat = shade(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 }));
    const wearMat = shade(new THREE.MeshStandardMaterial({ map: wearTex, vertexColors: true, transparent: true, depthWrite: false, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -3 }));
    const leafMat = shade(new THREE.MeshStandardMaterial({ map: leaves, vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 1, envMapIntensity: 1.3 }), s => { s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0') + '\nnormal = normalize(normal + (viewMatrix * vec4(SUN, 0.)).xyz * .55);').replace('float sky = bakedSky();', 'reflectedLight.directSpecular *= 0.; float sky = bakedSky();'); });
    setLandmarks(); buildSolids(); buildRamps(); const town = buildWalls(); buildKerbs(); mark('walls'); for (const r of town) plots(r); infill(); backlands(); buildGarages(); skyways(); finishSides(); mark('buildings');
    buildTunnel(); buildLandmarks(farMat); buildBridge(farMat); buildRoads(); mark('roads'); plant(); buildSmash(); mark('plants'); bake(); mark('bake');
    const groundMat = groundMaterial(); buildGround(groundMat); buildDeck(groundMat); mark('ground');
    const mats = { base: cityMat, mid: cityMat, detail: cityMat, smash: cityMat, marks: markMat, wear: wearMat, leaf: leafMat }; let tris = 0; for (const t of TIERS) bins[t].forEach((b, k) => { if (b && b.m) { tris += b.m / 3; addMesh(b.geometry(), mats[t], t, k); } }); bins = {}; buildMarkers(); buildHalos(); bus.on('circuit', e => circuit(e.on)); mark('merge');
    buildSea(); sun.castShadow = true; sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.06; sun.shadow.radius = 2.2; scene.add(sun, sun.target); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    setQuality(quality); stats = { ms: Math.round(performance.now() - t0), lap, tris }; return stats;
  }
  function setQuality(q) {
    Q = QUALITY[q] || QUALITY.medium; const c = sun.shadow.camera, on = Q.shadow > 0; sun.castShadow = on; U.trace.value = Q.trace; scene.fog.density = 1.42 / Q.far;
    if (on && sun.shadow.mapSize.x !== Q.shadow) { sun.shadow.mapSize.set(Q.shadow, Q.shadow); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
    // Wide but shallow: at 8 degrees a short frustum already covers a long stretch of ground.
    c.left = -80; c.right = 80; c.top = 42; c.bottom = -34; c.near = 5; c.far = 440; c.updateProjectionMatrix();
  }
  const right = new THREE.Vector3(), upv = new THREE.Vector3(), foc = new THREE.Vector3(), fwd = new THREE.Vector3();
  function update(dt, camera) {
    U.time.value += dt; const p = typeof G !== 'undefined' && G.player ? G.player.pos : camera.position; camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize();
    foc.copy(p).addScaledVector(fwd, 42); right.crossVectors(upv.set(0, 1, 0), sunDir).normalize(); upv.crossVectors(sunDir, right);
    // Move in whole shadow texels, or shadow edges crawl while driving.
    if (Q.shadow) { const tx = 160 / Q.shadow, ty = 76 / Q.shadow, a = foc.dot(right), b = foc.dot(upv); foc.addScaledVector(right, Math.round(a / tx) * tx - a).addScaledVector(upv, Math.round(b / ty) * ty - b); }
    sun.target.position.copy(foc); sun.position.copy(foc).addScaledVector(sunDir, 310); sun.target.updateMatrixWorld(); U.focus.value.set(foc.x, p.y, foc.z, Q.shadow ? 74 : 0);
    // The eye never goes under with a sinking car: beneath the surface there is only the dark sea bed.
    if (camera.position.y < 0.7) camera.position.y = 0.7;
    sea.position.set(camera.position.x, 0, camera.position.z); const cx = camera.position.x, cz = camera.position.z;
    for (let i = 0; i < live.length; i++) { const l = live[i], d = Math.hypot(l.x - cx, l.z - cz) - l.r, t = l.tier; l.m.visible = d < (t === 'base' || t === 'ground' ? Q.far : t === 'leaf' ? Q.far * 0.8 : t === 'mid' ? Q.near * 2 : t === 'marks' ? Q.near * 2 : t === 'wear' ? Q.near : t === 'smash' ? Q.near * 1.4 : Q.near); if (t === 'detail') l.m.castShadow = Q === QUALITY.high && d < -20; else if (t === 'mid') l.m.castShadow = d < 130; }
    for (let i = 0; i < extras.length; i++) { const e = extras[i]; e.m.visible = Math.hypot(e.x - cx, e.z - cz) - e.r < Q.far * 1.7; }
  }

  return { build, update, setQuality, relight: buildSky, smash, restore, sun, sunDir, fogColor, shade, get stats() { return stats; } };
})();
