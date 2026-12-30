'use strict';
// Everything that flies, burns, splashes or smears: spray, sparks, smoke, chips, skid marks, exhaust flames, speed streaks,
// lamp reflections and the parts knocked off cars.
//
// Five batches, one draw call each, whatever happens:
//   soft    lit, blended puffs: spray, smoke, dust, water        hot     glowing things: sparks, flames, flashes, rain streaks
//   ground  flat quads on the road: contact shadows, lamp light   skids   one long ribbon, oldest marks overwritten first
//   chips   tumbling slivers: glass, paint, planks, paper
// Only loose car parts (hoods, doors, wheels) are meshes of their own. Speeds are metres per second, colours linear.
//
// All movement runs on simulated time, so slow motion slows it and a pause freezes it. The rule for looks: short, low,
// and faded out close to the lens, so nothing ever covers the road ahead.

const Fx = (() => {
  const V3 = THREE.Vector3, Q4 = THREE.Quaternion, R = Math.random, rs = () => Math.random() * 2 - 1, GRAV = 16;
  let scene, cam, T = 0, dtNow = 0, thin = 1, dim = 1, tunnelT = 0, inTunnel = false, lit = false;
  const camVel = new V3(), camWas = new V3(), camDir = new V3(), v = new V3(), n = new V3(), q = new Q4(), dir = { x: 0, z: 0 }, nor = { x: 0, y: 1, z: 0 };
  const sun = { value: new V3(-0.9, 0.24, 0.37).normalize() }, sunCol = { value: new THREE.Color(1, 0.62, 0.32) }, sky = { value: new THREE.Color(0.2, 0.28, 0.32) }, pixel = { value: 0.001 }, dimU = { value: 1 };

  // ---- sprite sheet ------------------------------------------------------------------------------------------
  // Eight 128 px shapes: 0-1 smoke puffs, 2-3 droplet mist, 4 glow, 5 streak (bright end first), 6 flame, 7 flash.
  function sheet() {
    const N = 128, data = new Uint8Array(N * 4 * N * 2), rnd = seeded(5), lattice = Array.from({ length: 4096 }, rnd), put = (cell, fn) => {
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) data[(cell % 4) * N + i + ((cell >> 2) * N + j) * N * 4] = 255 * clamp(fn((i + 0.5) / N * 2 - 1, (j + 0.5) / N * 2 - 1), 0, 1);
    };
    const noise = (x, y) => { const i = Math.floor(x), j = Math.floor(y), a = smooth(0, 1, x - i), b = smooth(0, 1, y - j), g = (p, r) => lattice[(p & 63) + (r & 63) * 64]; return lerp(lerp(g(i, j), g(i + 1, j), a), lerp(g(i, j + 1), g(i + 1, j + 1), a), b); };
    const cloud = (x, y) => noise(x, y) * 0.5 + noise(x * 2.1, y * 2.1) * 0.28 + noise(x * 4.3, y * 4.3) * 0.22;
    for (const c of [0, 1]) put(c, (x, y) => { const r = Math.hypot(x, y) + (cloud(x * 2.4 + 9 + c * 17, y * 2.4 + 9) - 0.5) * 0.75; return smooth(0.86, 0.1, r) * smooth(1, 0.75, Math.hypot(x, y)) * (0.55 + 0.6 * cloud(x * 3 + 30, y * 3 + c * 11)); });
    for (const c of [2, 3]) {
      const dots = Array.from({ length: 150 }, () => { const a = rnd() * TAU, r = Math.pow(rnd(), 0.7) * 0.86; return [Math.cos(a) * r, Math.sin(a) * r, lerp(0.012, 0.045, rnd() * rnd()), (1 - r * 0.8) * lerp(0.4, 1, rnd())]; });
      put(c, (x, y) => { let s = 0.46 * Math.pow(Math.max(0, 1 - Math.hypot(x, y)), 1.6); for (const [a, b, r, k] of dots) { const d = Math.hypot(x - a, y - b) / r; if (d < 1.6) s += k * 0.62 * Math.exp(-d * d * 2); } return s * smooth(1, 0.8, Math.hypot(x, y)); });
    }
    put(4, (x, y) => Math.pow(Math.max(0, 1 - Math.hypot(x, y)), 2.2));
    put(5, (x, y) => Math.exp(-y * y * 9 / (0.06 + 0.94 * smooth(-1, 0.75, x))) * smooth(-1, 0.5, x) * smooth(1, 0.86, x) * smooth(1, 0.6, Math.abs(y)));
    put(6, (x, y) => { const w = 0.62 * Math.pow(clamp((1 - x) / 1.7, 0, 1), 0.8) * smooth(-1, -0.7, x) + 0.02; return Math.exp(-y * y / (w * w) * 2.6) * smooth(1, -0.2, x) * smooth(-1, -0.8, x); });
    put(7, (x, y) => { const r = Math.hypot(x, y), a = Math.atan2(y, x); return Math.pow(Math.max(0, 1 - r), 3) * 0.9 + Math.pow(Math.abs(Math.cos(a * 3 + 0.4)), 40) * Math.pow(Math.max(0, 1 - r), 1.6) * 0.7; });
    const t = new THREE.DataTexture(data, N * 4, N * 2, THREE.RedFormat); t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.needsUpdate = true; return t;
  }

  // ---- drawing batches ---------------------------------------------------------------------------------------
  // Colours are multiplied by opacity in the shader; the `add` value then slides one particle between covering what is
  // behind it (0) and only adding light (1), so fire and smoke can share a draw call.
  const BLEND = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor };
  const SPRITE = {
    vertexShader: `
      attribute vec4 a0, a1, a2, a3; uniform vec3 sun; uniform float pixel, nearFade; varying vec2 vUv; varying vec3 vN, vSun; varying vec4 vCol; varying vec3 vMix; varying float vLift;
      void main() {
        vec4 c = viewMatrix * vec4(a0.xyz, 1.0); vec3 s = (viewMatrix * vec4(a1.xyz, 0.0)).xyz; float depth = max(0.05, -c.z);
        s.z = clamp(s.z, -0.7 * depth, 0.7 * depth);
        vec2 along = s.xy + c.xy * (s.z / depth); float len = length(along);        // how the streak looks from here, perspective included
        vec2 d = len > 0.001 ? along / len : vec2(cos(a1.w), sin(a1.w));
        float size = max(a0.w, depth * pixel * 1.4), dimmer = a0.w / size;           // thinner than a pixel: keep the pixel, lose the light
        vec2 o = d * (position.x * (size + len) + (a3.x == 6.0 ? size * 0.5 : 0.0)) + vec2(-d.y, d.x) * position.y * size; c.xy += o;
        vec2 cell = vec2(mod(a3.x, 4.0), floor(a3.x / 4.0)); vUv = (cell + 0.02 + 0.96 * (position.xy + 0.5)) / vec2(4.0, 2.0);
        vN = vec3(d * position.x + vec2(-d.y, d.x) * position.y, 0.0) * 2.0; vSun = (viewMatrix * vec4(sun, 0.0)).xyz;
        float glow = pow(max(0.0, dot(normalize(c.xyz), vSun)), 3.5);
        vCol = vec4(a2.rgb, a2.a * dimmer * smoothstep(nearFade * 0.25, nearFade, depth)); vMix = vec3(a3.y, a3.z, glow);
        vec3 up = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz; vLift = a3.z > 0.0 ? (a0.y + dot(vec3(o, 0.0), up) - a3.w) / (a0.w * 0.3 + 0.05) : 1.0;
        gl_Position = projectionMatrix * c;
      }`,
    fragmentShader: `
      uniform sampler2D map; uniform vec3 sunCol, sky; uniform float dim; varying vec2 vUv; varying vec3 vN, vSun; varying vec4 vCol; varying vec3 vMix; varying float vLift;
      void main() {
        float a = texture2D(map, vUv).r * vCol.a * clamp(vLift, 0.0, 1.0); if (a < 0.002) discard;
        vec3 n = vec3(vN.xy, sqrt(max(0.0, 1.0 - dot(vN.xy, vN.xy)))); float d = 0.5 + 0.5 * dot(n, vSun);
        vec3 c = vCol.rgb * mix(vec3(1.0), sky + sunCol * dim * (d * d * 0.8 + vMix.z * 1.6), vMix.y);
        gl_FragColor = vec4(c * a, a * (1.0 - vMix.x));
      }`,
  };
  const GROUND = {
    vertexShader: 'attribute vec4 a0, a1, a2, a3; varying vec2 u; varying vec4 vCol; varying float kind; void main() { u = position.xy * 2.0; vCol = a3; kind = a0.w; gl_Position = projectionMatrix * viewMatrix * vec4(a0.xyz + a1.xyz * u.y + a2.xyz * u.x, 1.0); }',
    fragmentShader: `
      varying vec2 u; varying vec4 vCol; varying float kind;
      void main() {
        vec2 p = abs(u); float a;
        if (kind < 0.5) { vec2 k = smoothstep(vec2(1.0), vec2(0.42, 0.5), p); a = k.x * k.y; }                             // under a car
        else if (kind < 1.5) a = exp(-u.x * u.x * 5.0) * smoothstep(1.0, 0.2, p.y) * smoothstep(1.0, 0.7, p.x);             // a lamp drawn out by the wet road
        else { float r = max(0.0, 1.0 - length(u)); a = r * r; }                                                            // a pool of light
        a *= vCol.a; gl_FragColor = vec4(vCol.rgb * a, kind < 0.5 ? a : 0.0);
      }`,
  };
  const FLOATS = 16;                       // per quad: a0..a3
  function batch(max, src, uniforms, order, extra) {
    const g = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(1, 1), array = new Float32Array(max * FLOATS), buf = new THREE.InstancedInterleavedBuffer(array, FLOATS); buf.setUsage(THREE.DynamicDrawUsage);
    g.index = plane.index; g.setAttribute('position', plane.attributes.position); for (let i = 0; i < 4; i++) g.setAttribute('a' + i, new THREE.InterleavedBufferAttribute(buf, 4, i * 4));
    g.instanceCount = 0; const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial(Object.assign({ uniforms }, src, BLEND, extra))); mesh.frustumCulled = false; mesh.renderOrder = order; mesh.visible = false; scene.add(mesh);
    return { mesh, buf, array, max, used: 0, range: { start: 0, count: 0 } };
  }
  function flush(b) { b.mesh.visible = b.used > 0; b.mesh.geometry.instanceCount = b.used; if (b.used) upload(b.buf, b.range, 0, b.used * FLOATS); }
  // Send only the part in use. The range object is reused, so this costs no garbage.
  function upload(buf, range, start, count) { range.start = start; range.count = count; buf.updateRanges.length = 0; buf.updateRanges.push(range); buf.needsUpdate = true; }

  // One quad for this picture only.
  function dot(b, x, y, z, size, sx, sy, sz, r, g, bl, alpha, cell, add) {
    if (b.used >= b.max) return; const o = b.used++ * FLOATS, a = b.array;
    a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = size; a[o + 4] = sx; a[o + 5] = sy; a[o + 6] = sz; a[o + 7] = 0; a[o + 8] = r; a[o + 9] = g; a[o + 10] = bl; a[o + 11] = alpha; a[o + 12] = cell; a[o + 13] = add; a[o + 14] = 0; a[o + 15] = 0;
  }
  function decal(x, y, z, kind, ux, uy, uz, wx, wy, wz, r, g, bl, alpha) {
    const b = ground; if (b.used >= b.max || alpha < 0.004) return; const o = b.used++ * FLOATS, a = b.array;
    a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = kind; a[o + 4] = ux; a[o + 5] = uy; a[o + 6] = uz; a[o + 8] = wx; a[o + 9] = wy; a[o + 10] = wz; a[o + 12] = r; a[o + 13] = g; a[o + 14] = bl; a[o + 15] = alpha;
  }

  // ---- particles ---------------------------------------------------------------------------------------------
  // life [from, to] s; size [born, dead] m; rgb; a opacity; add, lit as above; drag /s; fall: share of gravity; streak: seconds
  // of travel drawn as length; heat: cools from its colour to dull red; hop: bounces; soak: share of the pool it may fill.
  const KIND = {
    spray: { cell: 2, two: 1, life: [0.22, 0.46], size: [0.2, 0.85], rgb: [0.85, 0.88, 0.9], a: 0.16, add: 0.3, lit: 1, drag: 4.5, fall: 0.16, streak: 0.014, soak: 0.7 },
    slip: { cell: 0, two: 1, life: [0.4, 0.8], size: [0.3, 1.5], rgb: [0.62, 0.65, 0.66], a: 0.2, add: 0.1, lit: 1, drag: 3, fall: -0.03, streak: 0, soak: 0.75 },
    smoke: { cell: 0, two: 1, life: [0.8, 1.7], size: [0.4, 1.9], rgb: [0.2, 0.2, 0.2], a: 0.34, add: 0, lit: 1, drag: 1.6, fall: -0.1, streak: 0, soak: 0.85 },
    soot: { cell: 0, two: 1, life: [1.0, 2.2], size: [0.9, 3.6], rgb: [0.075, 0.07, 0.068], a: 0.6, add: 0, lit: 1, drag: 2.2, fall: -0.16, streak: 0, soak: 1 },
    dust: { cell: 0, two: 1, life: [0.35, 0.95], size: [0.3, 1.7], rgb: [0.5, 0.42, 0.34], a: 0.42, add: 0, lit: 1, drag: 4, fall: 0.03, streak: 0, soak: 0.95 },
    water: { cell: 2, two: 1, life: [0.6, 1.5], size: [0.35, 2.1], rgb: [1.25, 1.3, 1.32], a: 0.7, add: 0.15, lit: 1, drag: 0.6, fall: 0.8, streak: 0.09, soak: 1 },
    fire: { cell: 0, two: 1, life: [0.22, 0.6], size: [0.7, 2.7], rgb: [5, 1.9, 0.36], a: 0.7, add: 0.38, lit: 0, drag: 2.4, fall: -0.2, streak: 0, heat: 1, soak: 1 },
    spark: { cell: 5, life: [0.25, 0.85], size: [0.03, 0.018], rgb: [18, 9.5, 3.4], a: 1, add: 1, lit: 0, drag: 0.9, fall: 1, streak: 0.02, heat: 1, hop: 1, soak: 0.9 },
    flash: { cell: 7, life: [0.05, 0.1], size: [2, 3], rgb: [7, 5.4, 3.6], a: 0.8, add: 1, lit: 0, drag: 0, fall: 0, streak: 0, soak: 1 },
    ember: { cell: 4, life: [0.08, 0.16], size: [0.9, 1.6], rgb: [4, 1.7, 0.5], a: 0.5, add: 1, lit: 0, drag: 0, fall: 0, streak: 0, soak: 1 },
  };
  const S = 24;                            // numbers per particle, see `put`
  function pool(cap, b) { return { d: new Float32Array(cap * S), k: new Array(cap).fill(null), cap, n: 0, b }; }
  let soft, hot, ground, softB, hotB;

  function put(p, k, x, y, z, vx, vy, vz, size = 1, alpha = 1, rgb = k.rgb, gy = y - 0.3) {
    if (p.n >= p.cap * k.soak) return; const i = p.n++, o = i * S, d = p.d; p.k[i] = k;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = vx; d[o + 4] = vy; d[o + 5] = vz; d[o + 6] = 0; d[o + 7] = lerp(k.life[0], k.life[1], R()); const s = size * lerp(0.75, 1.25, R()); d[o + 8] = k.size[0] * s; d[o + 9] = k.size[1] * s;
    d[o + 10] = rgb[0]; d[o + 11] = rgb[1]; d[o + 12] = rgb[2]; d[o + 13] = k.a * alpha; d[o + 14] = R() * TAU; d[o + 15] = rs() * 1.2; d[o + 16] = k.cell + (k.two ? (R() * 2 | 0) : 0); d[o + 17] = gy;
  }
  // Move every particle and write the living ones, oldest first, straight into the batch.
  function run(p, dt) {
    const d = p.d, b = p.b, a = b.array; let w = 0;
    for (let i = 0; i < p.n; i++) {
      let o = i * S; const k = p.k[i], age = d[o + 6] += dt; if (age >= d[o + 7]) continue;
      if (w !== i) { d.copyWithin(w * S, o, o + S); p.k[w] = k; o = w * S; }
      const slow = Math.exp(-k.drag * dt); d[o + 3] *= slow; d[o + 5] *= slow; d[o + 4] = d[o + 4] * slow - GRAV * k.fall * dt;
      d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt; d[o + 14] += d[o + 15] * dt;
      if (k.hop && d[o + 4] < 0 && d[o + 1] < d[o + 17] + 0.6) { const h = d[o + 17] = World.h(d[o], d[o + 2]); if (d[o + 1] < h + 0.015) { d[o + 1] = h + 0.015; d[o + 4] *= -0.42; d[o + 3] *= 0.72; d[o + 5] *= 0.72; } }
      const t = age / d[o + 7], left = 1 - t, g = w * FLOATS, fade = k.hop ? Math.sqrt(left) : k.heat ? left : Math.min(1, t * (k.streak ? 30 : 9)) * left * Math.sqrt(left), cool = k.heat ? left : 1;
      a[g] = d[o]; a[g + 1] = d[o + 1]; a[g + 2] = d[o + 2]; a[g + 3] = lerp(d[o + 8], d[o + 9], 1 - left * left);
      a[g + 4] = d[o + 3] * k.streak; a[g + 5] = d[o + 4] * k.streak; a[g + 6] = d[o + 5] * k.streak; a[g + 7] = d[o + 14];
      a[g + 8] = d[o + 10] * cool * (0.4 + 0.6 * cool); a[g + 9] = d[o + 11] * cool * (0.35 + 0.65 * cool); a[g + 10] = d[o + 12] * cool * cool; a[g + 11] = d[o + 13] * fade;
      a[g + 12] = d[o + 16]; a[g + 13] = k.add < 1 ? k.add * left : 1; a[g + 14] = k.lit; a[g + 15] = d[o + 17]; w++;
    }
    p.n = w; b.used = w;
  }

  // ---- chips -------------------------------------------------------------------------------------------------
  // Flat slivers that tumble about one axis, bounce, lie down and disappear. Oldest replaced first.
  const CHIPS = 420, C = 18, cd = new Float32Array(CHIPS * C), chipRange = { start: 0, count: 0 }, tintRange = { start: 0, count: 0 }; let chips, nextChip = 0;
  function chip(x, y, z, vx, vy, vz, sx, sy, sz, col, life = 3.5, drag = 0.2) {
    const o = nextChip * C; nextChip = (nextChip + 1) % CHIPS;
    cd[o] = x; cd[o + 1] = y; cd[o + 2] = z; cd[o + 3] = vx; cd[o + 4] = vy; cd[o + 5] = vz; cd[o + 6] = R() * TAU; cd[o + 7] = rs() * 8; cd[o + 8] = R() * TAU; cd[o + 9] = (8 + R() * 22) * (R() < 0.5 ? -1 : 1) / (1 + sx * 1.5);
    cd[o + 10] = sx; cd[o + 11] = sy; cd[o + 12] = sz; cd[o + 13] = life * lerp(0.7, 1.2, R()); cd[o + 14] = drag; cd[o + 15] = col.r; cd[o + 16] = col.g; cd[o + 17] = col.b;
  }
  function runChips(dt) {
    const m = chips.instanceMatrix.array, t = chips.instanceColor.array, eye = cam.position; let w = 0;
    for (let i = 0; i < CHIPS; i++) {
      const o = i * C; if (cd[o + 13] <= 0) continue; cd[o + 13] -= dt;
      const slow = Math.exp(-cd[o + 14] * dt); cd[o + 3] *= slow; cd[o + 5] *= slow; cd[o + 4] = cd[o + 4] * slow - GRAV * dt / (1 + cd[o + 14] * 1.5);
      cd[o] += cd[o + 3] * dt; cd[o + 1] += cd[o + 4] * dt; cd[o + 2] += cd[o + 5] * dt; cd[o + 6] += cd[o + 7] * dt; cd[o + 8] += cd[o + 9] * dt;
      if (dt > 0 && (cd[o + 3] || cd[o + 4] || cd[o + 5])) {
        const h = World.h(cd[o], cd[o + 2]) + cd[o + 11] + 0.012, wall = World.sdf(cd[o], cd[o + 2]);
        if (wall > 0) { World.wallDir(cd[o], cd[o + 2], dir); const k = cd[o + 3] * dir.x + cd[o + 5] * dir.z; cd[o] -= dir.x * wall; cd[o + 2] -= dir.z * wall; if (k > 0) { cd[o + 3] -= dir.x * k * 1.4; cd[o + 5] -= dir.z * k * 1.4; } }
        if (cd[o + 1] < h) {
          cd[o + 1] = h; cd[o + 4] = cd[o + 4] < -1.6 ? -cd[o + 4] * 0.32 : 0; cd[o + 3] *= 0.72; cd[o + 5] *= 0.72; cd[o + 7] *= 0.6; cd[o + 9] *= 0.62;
          if (!cd[o + 4]) { cd[o + 7] = 0; cd[o + 9] = 0; cd[o + 8] += (Math.round(cd[o + 8] / Math.PI) * Math.PI - cd[o + 8]) * ease(14, dt); if (Math.abs(cd[o + 3]) + Math.abs(cd[o + 5]) < 0.15 && Math.abs(Math.sin(cd[o + 8])) < 0.03) cd[o + 3] = cd[o + 5] = 0; }
        }
      }
      // Turn about y by the heading, then about its own length by the tilt.
      // Big pieces shrink away as they near the lens: nothing may cover the road ahead.
      let s = Math.min(1, cd[o + 13] * 3); if (cd[o + 10] > 0.07) s *= smooth(5, 11, Math.hypot(cd[o] - eye.x, cd[o + 1] - eye.y, cd[o + 2] - eye.z)); if (s < 0.02) continue;
      const a = Math.sin(cd[o + 6]), b = Math.cos(cd[o + 6]), e = Math.sin(cd[o + 8]), f = Math.cos(cd[o + 8]), X = cd[o + 10] * s, Y = cd[o + 11] * s, Z = cd[o + 12] * s, g = w * 16;
      m[g] = b * X; m[g + 1] = 0; m[g + 2] = -a * X; m[g + 3] = 0; m[g + 4] = a * e * Y; m[g + 5] = f * Y; m[g + 6] = b * e * Y; m[g + 7] = 0; m[g + 8] = a * f * Z; m[g + 9] = -e * Z; m[g + 10] = b * f * Z; m[g + 11] = 0; m[g + 12] = cd[o]; m[g + 13] = cd[o + 1]; m[g + 14] = cd[o + 2]; m[g + 15] = 1;
      t[w * 3] = cd[o + 15]; t[w * 3 + 1] = cd[o + 16]; t[w * 3 + 2] = cd[o + 17]; w++;
    }
    chips.count = w; chips.visible = w > 0; if (w) { upload(chips.instanceMatrix, chipRange, 0, w * 16); upload(chips.instanceColor, tintRange, 0, w * 3); }
  }
  const tints = {}, tint = hex => tints[hex] || (tints[hex] = new THREE.Color(hex));
  const paintOf = c => tint(c.kind === 'traffic' ? TRAFFIC_PAINTS[c.paint] : c.look ? c.look.paint : c.spec.paints[c.paint]);
  const GLASS = ['#cfe6e6', '#a9c4c6', '#e8f4f2'], METAL = ['#6f7478', '#3a3e42', '#9a9ea1'], pick = l => tint(l[R() * l.length | 0]);

  // ---- skid marks --------------------------------------------------------------------------------------------
  const MARKS = 1800, MF = 6, STRIDE = MF * 4, md = new Float32Array(MARKS * STRIDE), clock = { value: 0 }, markRange = { start: 0, count: 0 }; let marks, markBuf, nextMark = 0, dirtyA = MARKS, dirtyB = -1;
  function buildMarks() {
    const g = new THREE.BufferGeometry(), idx = new Uint16Array(MARKS * 6); for (let i = 0; i < MARKS; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    markBuf = new THREE.InterleavedBuffer(md, MF); markBuf.setUsage(THREE.DynamicDrawUsage); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.setAttribute('position', new THREE.InterleavedBufferAttribute(markBuf, 3, 0)); g.setAttribute('info', new THREE.InterleavedBufferAttribute(markBuf, 3, 3));
    marks = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { clock }, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      vertexShader: 'attribute vec3 info; uniform float clock; varying vec2 u; void main() { u = vec2(info.x, info.y * smoothstep(16.0, 9.0, clock - info.z)); gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying vec2 u; void main() { float x = abs(u.x), a = u.y * smoothstep(1.0, 0.7, x) * (0.72 + 0.28 * cos(u.x * 14.0)); gl_FragColor = vec4(0.006, 0.007, 0.008, a); }' }));
    marks.frustumCulled = false; marks.renderOrder = 1; marks.visible = false; scene.add(marks);
  }
  function vert(i, k, x, z, side, a) { const o = i * STRIDE + k * MF; md[o] = x; md[o + 1] = World.h(x, z) + 0.022; md[o + 2] = z; md[o + 3] = side; md[o + 4] = a; md[o + 5] = T; }
  // Carry the mark of wheel w on to (x, z). A piece grows with the wheel until it is long enough, then the next starts at its end.
  function mark(f, w, x, z, a, half) {
    if (!f.on[w]) { f.on[w] = 1; f.now[w] = f.last[w] = -1; f.lx[w] = x; f.lz[w] = z; return; }
    const ox = f.lx[w], oz = f.lz[w], dx = x - ox, dz = z - oz, L = Math.hypot(dx, dz); if (L < 0.08) return;
    const px = -dz / L * half, pz = dx / L * half; let i = f.now[w];
    if (i < 0) {
      i = f.now[w] = nextMark; nextMark = (nextMark + 1) % MARKS; const j = f.last[w];
      if (j >= 0) md.copyWithin(i * STRIDE, j * STRIDE + 2 * MF, j * STRIDE + 4 * MF); else { vert(i, 0, ox + px, oz + pz, 1, 0); vert(i, 1, ox - px, oz - pz, -1, 0); }
    }
    vert(i, 2, x + px, z + pz, 1, a); vert(i, 3, x - px, z - pz, -1, a); dirtyA = Math.min(dirtyA, i); dirtyB = Math.max(dirtyB, i);
    if (L > 0.85) { f.last[w] = i; f.now[w] = -1; f.lx[w] = x; f.lz[w] = z; }
  }

  // ---- loose parts -------------------------------------------------------------------------------------------
  const parts = [], PARTS = 40, turn = new Q4(), axis = new V3();
  function fling(mesh, vel, dirv, speed) {
    while (parts.length >= PARTS) drop(0);
    const g = mesh.geometry; if (!g.boundingBox) g.computeBoundingBox(); const b = g.boundingBox, hx = (b.max.x - b.min.x) / 2, hy = (b.max.y - b.min.y) / 2, hz = (b.max.z - b.min.z) / 2, k = clamp(speed, 6, 60);
    scene.add(mesh);
    parts.push({ mesh, hx, hy, hz, age: 0, still: false, flat: hx <= hy && hx <= hz ? 0 : hy <= hz ? 1 : 2, size: mesh.scale.x,
      v: new V3(vel.x * lerp(0.7, 1.02, R()) + dirv.x * k * 0.16 + rs() * 3, Math.max(0, vel.y) * 0.5 + 2.2 + k * 0.09 * (0.5 + R()), vel.z * lerp(0.7, 1.02, R()) + dirv.z * k * 0.16 + rs() * 3), w: new V3(rs(), rs() * 0.7, rs()).multiplyScalar(4 + k * 0.16) });
  }
  // Panels come with a geometry of their own; wheels (which carry no name) still share theirs with every other car.
  function drop(i) { const p = parts[i]; scene.remove(p.mesh); if (p.mesh.name) p.mesh.geometry.dispose(); parts.splice(i, 1); }
  function runParts(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i], m = p.mesh, x = m.position, e = m.quaternion; p.age += dt;
      const dx = x.x - cam.position.x, dz = x.z - cam.position.z, far = dx * dx + dz * dz;
      if (p.age > 8.4 || far > 62500 || (far > 6400 && dx * camDir.x + dz * camDir.z < 0) || x.y < -2) { if (x.y < -2 && far < 10000) for (let j = 0; j < 5; j++) put(soft, KIND.water, x.x, 0.1, x.z, rs(), 2 + R() * 3, rs(), 0.4, 0.7, undefined, 0); drop(i); continue; }
      if (p.age > 8) m.scale.setScalar(p.size * Math.max(0.01, (8.4 - p.age) / 0.4));
      if (p.still || dt <= 0) continue;
      p.v.y -= GRAV * dt; x.addScaledVector(p.v, dt); const spin = p.w.length(); if (spin > 0.01) e.premultiply(turn.setFromAxisAngle(axis.copy(p.w).multiplyScalar(1 / spin), spin * dt)).normalize();
      const wall = World.sdf(x.x, x.z) + 0.2;
      if (wall > 0) { World.wallDir(x.x, x.z, dir); x.x -= dir.x * wall; x.z -= dir.z * wall; const k = p.v.x * dir.x + p.v.z * dir.z; if (k > 0) { p.v.x -= dir.x * k * 1.45; p.v.z -= dir.z * k * 1.45; p.w.multiplyScalar(0.8); if (k > 5) sparks(x.x + dir.x * 0.2, x.y, x.z + dir.z * 0.2, 5, p.v.x, 1, p.v.z, 3); } }
      // How far the part reaches down as it is turned now: the y row of its rotation times its half sizes.
      const reach = Math.abs(2 * (e.x * e.y + e.w * e.z)) * p.hx + Math.abs(1 - 2 * (e.x * e.x + e.z * e.z)) * p.hy + Math.abs(2 * (e.y * e.z - e.w * e.x)) * p.hz, floor = World.h(x.x, x.z) + reach;
      if (x.y > floor) continue;
      x.y = floor; const go = Math.hypot(p.v.x, p.v.z), down = -p.v.y; p.v.y = down > 1.8 ? down * 0.36 : 0; const drag = down > 1.8 ? 0.8 : Math.exp(-2.2 * dt); p.v.x *= drag; p.v.z *= drag;
      if (go > 7 && R() < 0.55) sparks(x.x, floor - reach + 0.04, x.z, 2, p.v.x * 0.7, 0.8, p.v.z * 0.7, 1.6);
      if (down > 1.8) p.w.set(p.w.x * 0.7 + rs() * go * 0.16, p.w.y * 0.8, p.w.z * 0.7 + rs() * go * 0.16);
      else {   // sliding: lie down on the broad side
        p.w.multiplyScalar(Math.exp(-7 * dt)); axis.set(p.flat === 0 ? 1 : 0, p.flat === 1 ? 1 : 0, p.flat === 2 ? 1 : 0).applyQuaternion(e); World.normal(x.x, x.z, nor); n.copy(nor); if (axis.dot(n) < 0) n.negate();
        turn.setFromUnitVectors(axis, n); q.identity().slerp(turn, ease(9, dt)); e.premultiply(q).normalize(); if (go < 0.25 && axis.dot(n) > 0.999) p.still = true;
      }
    }
  }

  // ---- bursts ------------------------------------------------------------------------------------------------
  const near = (x, z) => { const dx = x - cam.position.x, dz = z - cam.position.z, d = Math.hypot(dx, dz); return d > 170 || (d > 30 && dx * camDir.x + dz * camDir.z < 0) ? 0 : lerp(1, 0.35, smooth(25, 150, d)) * thin; };
  function sparks(x, y, z, count, vx, vy, vz, spread, size = 1) {
    for (let i = 0; i < count; i++) { const k = 0.35 + R() * 0.75; put(hot, KIND.spark, x - vx * R() * dtNow, y, z - vz * R() * dtNow, vx * k + rs() * spread, vy * (0.4 + R()) + R() * spread * 0.6, vz * k + rs() * spread, size, 1, undefined, y - 0.5); }
  }
  function puffs(k, x, y, z, count, vx, vy, vz, spread, size = 1, alpha = 1, rgb, gy) { for (let i = 0; i < count; i++) put(soft, k, x + rs() * 0.3, y + rs() * 0.2, z + rs() * 0.3, vx + rs() * spread, vy + R() * spread * 0.6, vz + rs() * spread, size, alpha, rgb, gy === undefined ? World.h(x, z) : gy); }
  function shards(x, y, z, count, vx, vz, colours, big = 1, up = 4) { for (let i = 0; i < count; i++) { const k = 0.3 + R() * 0.7, s = lerp(0.015, 0.05, R() * R()) * big; chip(x + rs() * 0.4, y + rs() * 0.3, z + rs() * 0.4, vx * k + rs() * 4, 1 + R() * up, vz * k + rs() * 4, s, 0.004, s * lerp(0.6, 1.8, R()), colours.isColor ? colours : pick(colours), 3.5); } }

  function impact(e) {
    const c = e.car, p = c.seen || c.pos, k = near(p.x, p.z), s = e.speed; if (!k) return; const vx = c.vel.x, vz = c.vel.z;
    if (e.kind === 'ground') {
      const y = World.h(p.x, p.z) + 0.08; if (p.y < -0.5) return;
      if (c.wrecked) sparks(p.x, y, p.z, k * clamp(s * 1.8, 4, 34), vx * 0.8, 2.5, vz * 0.8, 3.5);
      puffs(KIND.dust, p.x, y + 0.1, p.z, k * clamp(s * 0.35, 1, 6), vx * 0.25, 0.4, vz * 0.25, 2.2, 0.8, 0.6, WET); if (s > 11) shards(p.x, y + 0.2, p.z, k * 8, vx, vz, paintOf(c), 1.4); return;
    }
    // Wall hits report the middle of the car, so go out to the side that touched.
    let x = e.pos.x, y = e.pos.y, z = e.pos.z; const d = e.dir;
    if (e.kind === 'wall') { const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), a = Math.abs(d.x * fx + d.z * fz) * c.half.l + Math.abs(-d.x * fz + d.z * fx) * c.half.w; x = p.x - d.x * a; z = p.z - d.z * a; y = p.y + 0.5; }
    sparks(x, y, z, k * clamp(s * 2, 6, 60), vx * 0.7 + d.x * s * 0.22, 2.4, vz * 0.7 + d.z * s * 0.22, 2 + s * 0.13);
    if (s > 6) put(hot, KIND.ember, x, y, z, vx * 0.5, 0, vz * 0.5, clamp(s / 22, 0.4, 1.3));
    if (e.kind === 'wall' && s > 5) puffs(KIND.dust, x, y, z, k * clamp(s * 0.4, 2, 12), vx * 0.3 + d.x * 3, 0.6, vz * 0.3 + d.z * 3, 1.6 + s * 0.05, clamp(s / 20, 0.5, 1.2), 0.9);
    if (s > 7) { shards(x, y, z, k * clamp(s * 0.7, 4, 22), vx * 0.8, vz * 0.8, paintOf(c)); if (e.other) shards(x, y, z, k * clamp(s * 0.4, 2, 12), vx * 0.8, vz * 0.8, paintOf(e.other)); }
    if (s > 11) shards(x, y + 0.4, z, k * clamp(s, 8, 34), vx * 0.85, vz * 0.85, GLASS, 0.9);
  }
  const WET = [0.42, 0.43, 0.43];

  function fireball(x, y, z, vx, vz, k, size) {
    put(hot, KIND.flash, x, y + 0.6, z, vx, 0, vz, 1.15 * size, 0.8);
    for (let i = 0; i < 20 * k; i++) put(soft, KIND.soot, x + rs() * size, y + R() * size, z + rs() * size, vx * 0.6 + rs() * 6 * size, 2.5 + R() * 5 * size, vz * 0.6 + rs() * 6 * size, size * 0.8, 1, undefined, World.h(x, z));
    for (let i = 0; i < 24 * k; i++) put(hot, KIND.fire, x + rs() * 0.7 * size, y + R() * 0.9 * size, z + rs() * 0.7 * size, vx * 0.85 + rs() * 5 * size, 1 + R() * 5 * size, vz * 0.85 + rs() * 5 * size, size * 0.85);
    sparks(x, y + 0.5, z, 60 * k, vx, 7, vz, 11, 1.2);
  }
  function wreck(e) {
    const c = e.car, p = c.seen || c.pos, k = near(p.x, p.z), f = state(c); f.burn = 0; if (!k || e.how === 'water') return;
    const v0 = Math.hypot(c.vel.x, c.vel.z) || 1, x = p.x + c.vel.x / v0 * c.half.l * 0.8, z = p.z + c.vel.z / v0 * c.half.l * 0.8, y = p.y + 0.6, vx = c.vel.x * 0.85, vz = c.vel.z * 0.85;
    put(hot, KIND.flash, x, y, z, vx, 0, vz, 0.75, 0.7); sparks(x, y, z, 90 * k, vx * 0.9, 4, vz * 0.9, 7, 1.15);
    shards(x, y + 0.4, z, 46 * k, vx, vz, GLASS, 1, 6); shards(x, y, z, 24 * k, vx, vz, paintOf(c), 1.7, 6); shards(x, y, z, 14 * k, vx, vz, METAL, 1.6, 6);
    puffs(KIND.dust, x, p.y + 0.4, z, 9 * k, vx * 0.4, 0.8, vz * 0.4, 3.2, 1.1, 0.8, WET);
    if ((c.wreckSpeed || v0) > 56 && e.how !== 'land' && R() < 0.3) fireball(x, y, z, vx, vz, k, 0.8);
  }

  // A flat thing in pieces: planks spread over a panel w wide and h high, centred on (x, y, z).
  function planks(o, y, w, h, count, colours, c, push, len) {
    const rx = Math.cos(o.yaw), rz = -Math.sin(o.yaw);
    for (let i = 0; i < count; i++) { const a = rs() * w / 2, k = lerp(0.45, 1.02, R()) * push, L = len * lerp(0.4, 1, R()); chip(o.x + rx * a, y + rs() * h / 2, o.z + rz * a, c.vel.x * k + rs() * 4, 1.5 + R() * 6, c.vel.z * k + rs() * 4, L / 2, 0.012, lerp(0.05, 0.09, R()), pick(colours), 5, 0.35); }
  }
  const BITS = { bin: ['#2f5a48', '#20302b', '#d8d2c2'], bollard: ['#d9d4c8', '#23282b'], planter: ['#a5603c', '#4c6b35', '#3a2b20'], table: ['#e6e0d2', '#7a5534'], sign: ['#ffc400', '#e8e4d8', '#6f7478'], cone: ['#e2571e', '#efeae0'], crate: ['#a8824f', '#8a6638'], bench: ['#7a5534', '#2c3134'] };
  const RED = ['#c5301d', '#efe9dd'], SIGN = ['#ffc400', '#efe9dd', '#b08a58', '#8d6b41', '#23282b'], PAPER = ['#f4efe6', '#e6dcc4', '#ffd84a'];
  function smash(e) {
    const o = e.item, c = e.car, k = near(o.x, o.z); if (!k) return; const y = World.h(o.x, o.z), vx = c.vel.x, vz = c.vel.z;
    if (e.kind === 'prop') { const l = BITS[o.kind] || METAL; shards(o.x, y + 0.5, o.z, 16 * k, vx * 0.95, vz * 0.95, l, 3.4, 7); planks(o, y + 0.5, 0.7, 0.6, 5 * k, l, c, 1, 0.55); puffs(KIND.dust, o.x, y + 0.3, o.z, 3 * k, vx * 0.3, 0.6, vz * 0.3, 1.5, 0.6, 0.5); }
    else if (e.kind === 'snitch') { put(hot, KIND.flash, o.x, y + 2.3, o.z, 0, 0, 0, 0.7, 0.9, COLD); shards(o.x, y + 2.2, o.z, 26 * k, vx * 0.6, vz * 0.6, GLASS, 1.2, 5); shards(o.x, y + 1.6, o.z, 12 * k, vx * 0.8, vz * 0.8, METAL, 2.6, 5); sparks(o.x, y + 1.8, o.z, 40 * k, vx * 0.5, 3, vz * 0.5, 5); }
    else if (e.kind === 'board') {
      planks(o, o.y, o.w, o.h, 44 * k, SIGN, c, 0.95, 1.5);
      for (let i = 0; i < 18 * k; i++) { const a = rs() * o.w / 2; chip(o.x + Math.cos(o.yaw) * a, o.y + rs() * o.h / 2, o.z - Math.sin(o.yaw) * a, vx * 0.5 + rs() * 5, 2 + R() * 5, vz * 0.5 + rs() * 5, 0.09 + R() * 0.12, 0.002, 0.12, pick(PAPER), 5, 1.8); }
      puffs(KIND.dust, o.x, o.y, o.z, 6 * k, vx * 0.4, 0, vz * 0.4, 3, 1, 0.45, undefined, y);
    } else { planks(o, y + 0.85, o.w, 0.9, 26 * k, RED, c, 1, 1.6); shards(o.x, y + 0.7, o.z, 14 * k, vx, vz, RED, 2.4, 6); puffs(KIND.dust, o.x, y + 0.4, o.z, 4 * k, vx * 0.3, 0.5, vz * 0.3, 2.4, 0.8, 0.5); }
  }
  const COLD = [7, 8, 9];
  function splash(e) {
    const c = e.car, x = c.pos.x, z = c.pos.z, k = near(x, z), v0 = clamp(c.vel.length() / 40, 0.5, 1.2); if (!k) return;
    for (let i = 0; i < 90 * k; i++) { const a = R() * TAU, r = R() * 1.1; put(soft, KIND.water, x + Math.sin(a) * r, 0.2, z + Math.cos(a) * r, c.vel.x * 0.12 + Math.sin(a) * 1.6, (4 + R() * R() * 17) * v0, c.vel.z * 0.12 + Math.cos(a) * 1.6, 0.9, 1, undefined, -0.1); }
    for (let i = 0; i < 60 * k; i++) { const a = R() * TAU; put(soft, KIND.water, x + Math.sin(a) * 1.5, 0.2, z + Math.cos(a) * 1.5, c.vel.x * 0.2 + Math.sin(a) * (3 + R() * 6), 1 + R() * 4.5, c.vel.z * 0.2 + Math.cos(a) * (4 + R() * 5), 0.75, 0.8, undefined, -0.1); }
  }
  function land(e) {
    const c = e.car, p = c.seen || c.pos, k = near(p.x, p.z) * clamp(e.air * 1.3, 0.35, 1.4); if (!k) return; const sx = Math.sin(c.yaw), cz = Math.cos(c.yaw);
    for (let i = 0; i < 4; i++) { const a = (i & 1 ? 1 : -1) * c.half.w * 0.8, b = (i & 2 ? 0.6 : -0.6) * c.half.l, x = p.x - cz * a + sx * b, z = p.z + sx * a + cz * b, y = World.h(x, z) + 0.06; sparks(x, y, z, 9 * k, c.vel.x * 0.75, 1.6, c.vel.z * 0.75, 2); puffs(KIND.dust, x, y + 0.1, z, 2.4 * k, c.vel.x * 0.35 - cz * a * 2, 0.3, c.vel.z * 0.35 + sx * a * 2, 1.2, 0.7, 0.55, WET); }
  }

  // ---- cars, every picture -----------------------------------------------------------------------------------
  // Exhaust tips [x, y, z] from carmodels.js, and how far up they point; wheels sit at about 0.6 of the half length and 0.86 of the half width.
  const PIPES = { tamarin: [0.14, 0.375, -2.26], kittiwake: [0.075, 0.33, -2.02], bulwark: [0.685, 0.42, -2.55], drayman: [0.985, 1.78, -0.62, 0.7], solenne: [0.15, 0.66, -2.3],
    pellam: [0.565, 0.365, -2.41], fennick: [0.51, 0.36, -2.4], merrow: [0.115, 0.33, -2.06], ostler: [0.74, 0.42, -2.4], isolde: [0.5, 0.35, -2.48], nightjar: [0.075, 0.66, -2.4] };
  const state = c => c.fx || (c.fx = { on: [0, 0, 0, 0], now: [-1, -1, -1, -1], last: [-1, -1, -1, -1], lx: [0, 0, 0, 0], lz: [0, 0, 0, 0], spray: 0, slip: 0, rub: 0, burn: 9, x: 0, z: 0 });
  const lift = f => { for (let w = 0; w < 4; w++) f.on[w] = 0; };

  function car(c, dt) {
    const p = c.seen || c.pos, dx = p.x - cam.position.x, dz = p.z - cam.position.z, d = Math.hypot(dx, dz); if (d > 130) return;
    const f = state(c), ahead = dx * camDir.x + dz * camDir.z, h = c.half, sx = Math.sin(c.yaw), cz = Math.cos(c.yaw), sp = Math.hypot(c.vel.x, c.vel.z), me = c === G.player;
    if (Math.abs(p.x - f.x) + Math.abs(p.z - f.z) > 14) lift(f); f.x = p.x; f.z = p.z;
    if (ahead < -9) { lift(f); return; }
    const gy = World.h(p.x, p.z), up = p.y - gy; World.normal(p.x, p.z, nor); const slope = (x, z) => -(nor.x * x + nor.z * z) / nor.y, close = smooth(130, 90, d);

    // Contact shadow: tight and dark on the ground, wide and faint in the air.
    if (up < 4 && gy > -1 && c.quat) { const o = clamp(up / 4, 0, 1), L = h.l * (1.12 + o * 0.5), w = h.w * (1.3 + o * 0.7); decal(p.x, gy + 0.03, p.z, 0, sx * L, slope(sx, cz) * L, cz * L, -cz * w, slope(-cz, sx) * w, sx * w, 0, 0, 0, 0.72 * (1 - o) * (1 - o) * close); }

    if (c.wrecked || c.loose) { broken(c, f, p, gy, d, dt, sp); return; }
    lamps(c, p, gy, d, dx, dz, sx, cz, close, slope, me); if (c.surging) flames(c, p, gy, sx, cz, slope);
    if (!c.grounded || dt <= 0 && !me) { lift(f); return; }

    // Spray and skid marks.
    const slide = c.sliding ? 1 : smooth(4, 10, Math.abs(c.slip || 0)), lock = !slide && c.brake > 0.5 && c.kind !== 'traffic' ? smooth(12, 22, sp) : 0, skid = Math.max(slide, lock * 0.7), k = thin * smooth(100, 30, d);
    f.spray += dt * k * smooth(12, 60, sp) * (me ? 430 : c.kind === 'traffic' ? 90 : 230) * (1 + slide * 0.9);
    for (; f.spray >= 1; f.spray--) {
      const side = R() < 0.5 ? 1 : -1, a = side * h.w * lerp(0.7, 0.95, R()), b = -h.l * 0.64, t = R() * dt, x = p.x - cz * a + sx * b - c.vel.x * t, z = p.z + sx * a + cz * b - c.vel.z * t, g = me ? lerp(0.55, 0.92, R()) : lerp(0.3, 0.72, R()), out = side * (R() * 2.6 - 0.4), rise = me ? 0.3 + R() * 1.2 : 0.7 + R() * 2.3;
      put(soft, KIND.spray, x, gy + 0.12 + R() * 0.12, z, c.vel.x * g - cz * out, rise, c.vel.z * g + sx * out, me ? 1.25 : 1.1, 1, undefined, gy - 0.05);
    }
    if (skid > 0.05 && sp > 5) {
      if (d < 70) for (let w = 0; w < 4; w++) { const a = (w & 1 ? 1 : -1) * h.w * 0.86, b = (w & 2 ? 0.6 : -0.6) * h.l; mark(f, w, p.x - cz * a + sx * b, p.z + sx * a + cz * b, (w & 2 ? 0.38 : 0.62) * skid, 0.12); }
      f.slip += dt * k * (slide * 46 + lock * 20);
      for (; f.slip >= 1; f.slip--) { const a = (R() < 0.5 ? 1 : -1) * h.w * 0.86, b = -h.l * 0.6, t = R() * dt; put(soft, KIND.slip, p.x - cz * a + sx * b - c.vel.x * t, gy + 0.2, p.z + sx * a + cz * b - c.vel.z * t, c.vel.x * 0.28 + rs(), 0.5 + R(), c.vel.z * 0.28 + rs(), me ? 0.75 : 1, me ? 0.8 : 1, undefined, gy); }
    } else lift(f);

    // Rubbing along a wall: the same two circles the physics uses, front and rear.
    if (sp > 9 && d < 90) for (let e = -1; e <= 1; e += 2) {
      const b = e * (h.l - h.w), x = p.x + sx * b, z = p.z + cz * b; if (World.sdf(x, z) + h.w + 0.06 < -0.07) continue;
      World.wallDir(x, z, dir); const X = x + dir.x * h.w, Z = z + dir.z * h.w, y = gy + 0.35 + R() * 0.35; f.rub += dt * k * smooth(8, 50, sp) * 260;
      const m = f.rub | 0; f.rub -= m; if (m) sparks(X, y, Z, m, c.vel.x * 0.75 - dir.x * 2.5, 1.7, c.vel.z * 0.75 - dir.z * 2.5, 1.7); dot(hotB, X, y, Z, 0.5 + R() * 0.3, 0, 0, 0, 5, 2.2, 0.7, 0.5, 4, 1);
    }
  }

  // Lamps mirrored in the wet road. The bright patch lies where the light would bounce to the camera, and stretches toward it.
  function lamps(c, p, gy, d, dx, dz, sx, cz, close, slope, me) {
    const away = (dx * sx + dz * cz) / (d || 1), rear = away > 0.1, s = c.spec, hi = c.half.h > 2 ? 0.85 : 0.72, eye = Math.max(0.4, cam.position.y - gy); if (Math.abs(away) < 0.1 || d < 2) return;
    const k = smooth(0.1, 0.5, Math.abs(away)) * close * smooth(3, 14, d) * (0.6 + 0.4 * (2 - dim)), b = (rear ? -1 : 1) * c.half.l * 0.99, brake = c.brake > 0.05 ? 1 : 0, ux = -dx / d, uz = -dz / d;
    for (let i = -1; i <= 1; i += 2) {
      const a = i * c.half.w * 0.76, x = p.x - cz * a + sx * b, z = p.z + sx * a + cz * b, reach = hi / (hi + eye) * d, L = clamp(reach * 0.95, 0.7, 5), at = Math.max(L * 0.9, reach), X = x + ux * at, Z = z + uz * at, w = 0.3 + d * 0.006;
      decal(X, World.h(X, Z) + 0.035, Z, 1, ux * L, slope(ux, uz) * L, uz * L, -uz * w, slope(-uz, ux) * w, ux * w, rear ? 1 : 1, rear ? 0.05 : 0.8, rear ? 0.025 : 0.5, k * (rear ? 0.05 + brake * 0.13 : 0.12) * (me ? 0.8 : 1));
    }
  }

  function flames(c, p, gy, sx, cz, slope) {
    const e = PIPES[c.specId] || PIPES.tamarin, t = T * 38 + c.id * 7;
    for (let i = -1; i <= 1; i += 2) {
      v.set(e[0] * i, e[1], e[2]).applyQuaternion(c.quat).add(p); n.set(i * 0.06, e[3] || 0.03, -1).normalize().applyQuaternion(c.quat); const j = 0.8 + 0.2 * Math.sin(t + i) * Math.sin(t * 0.37 + i * 2), L = 0.4 * j, x = v.x, y = v.y, z = v.z;
      dot(hotB, x + n.x * L * 0.55, y + n.y * L * 0.55, z + n.z * L * 0.55, 0.15, n.x * L, n.y * L, n.z * L, 5, 1.7, 0.4, 0.8, 6, 1);                                      // orange sheath
      dot(hotB, x + n.x * L * 0.3, y + n.y * L * 0.3, z + n.z * L * 0.3, 0.085, n.x * L * 0.5, n.y * L * 0.5, n.z * L * 0.5, 4, 7, 14, 1, 6, 1);                    // blue-white core
      dot(hotB, x + n.x * 0.12, y, z + n.z * 0.12, 0.62 * j, 0, 0, 0, 1.2, 0.8, 0.9, 0.3, 4, 1);
    }
    const x = p.x - sx * (c.half.l + 1.1), z = p.z - cz * (c.half.l + 1.1), g = 0.8 + 0.2 * Math.sin(t * 0.8); decal(x, World.h(x, z) + 0.035, z, 2, sx * 1.7, slope(sx, cz) * 1.7, cz * 1.7, -cz * 0.95, slope(-cz, sx) * 0.95, sx * 0.95, 0.9, 0.5, 0.32, 0.5 * g);
  }

  // A tumbling car: sparks from whichever corner is dragging, and a thread of smoke.
  function broken(c, f, p, gy, d, dt, sp) {
    lift(f); f.burn += dt; if (dt <= 0 || d > 100 || p.y < -0.8) return; const k = thin * smooth(100, 25, d);
    if (c.grounded && sp > 4) {
      let low = 1e9, x = 0, z = 0; for (let i = 0; i < 8; i++) { v.set((i & 1 ? 1 : -1) * c.half.w * 0.9, i & 4 ? c.half.h : 0.08, (i & 2 ? 1 : -1) * c.half.l * (i & 4 ? 0.45 : 0.95)).applyQuaternion(c.quat); const y = v.y + R() * 0.12; if (y < low) { low = y; x = p.x + v.x; z = p.z + v.z; } }
      f.rub += dt * k * smooth(3, 30, sp) * 190; const m = f.rub | 0; f.rub -= m; if (m) sparks(x, World.h(x, z) + 0.05, z, m, c.vel.x * 0.85, 1.5, c.vel.z * 0.85, 1.8);
    }
    if (f.burn < 5) { f.slip += dt * k * (c.kind === 'traffic' ? 7 : 17) * (1 - f.burn / 6); for (; f.slip >= 1; f.slip--) { v.set(rs() * 0.3, c.half.h * 0.55, c.half.l * 0.6).applyQuaternion(c.quat); put(soft, KIND.smoke, p.x + v.x, p.y + v.y, p.z + v.z, c.vel.x * 0.3 + rs() * 0.4, 0.9 + R(), c.vel.z * 0.3 + rs() * 0.4, 0.8, 0.8, undefined, gy); } }
  }

  // Fine drops hanging in the air. They stay put in the world; the camera's own speed draws them out, and only the edges show.
  const DROPS = 90, drops = Array.from({ length: DROPS }, () => [R() * 22, R() * 9, R() * 22]), wrap = (a, m) => ((a % m) + m) % m;
  function streaks() {
    const sp = camVel.length(), k = smooth(46, 82, sp) * G.settings.camFx * (inTunnel ? 0 : 1); if (k < 0.02) return; const c = cam.position;
    for (const d of drops) {
      const x = wrap(d[0] - c.x, 22) - 11, y = wrap(d[1] - c.y, 9) - 3, z = wrap(d[2] - c.z, 22) - 11, f = x * camDir.x + y * camDir.y + z * camDir.z; if (f < 1.2) continue;
      const side = Math.sqrt(Math.max(0, x * x + y * y + z * z - f * f)) / f, a = smooth(0.42, 0.95, side) * smooth(11, 7, f) * k; if (a < 0.02) continue;
      dot(hotB, c.x + x, c.y + y, c.z + z, 0.012, -camVel.x * 0.011, -camVel.y * 0.011, -camVel.z * 0.011, 0.95, 0.86, 0.74, a * 0.42, 5, 0.6);
    }
  }

  // ---- public ------------------------------------------------------------------------------------------------
  // Take the light from the scene, so dust and spray match whatever sun city.js puts up.
  function readLight() {
    lit = true; scene.traverse(o => {
      if (o.isDirectionalLight) { sun.value.copy(o.position).sub(o.target.position).normalize(); sunCol.value.copy(o.color).multiplyScalar(o.intensity / Math.PI); }
      else if (o.isHemisphereLight || o.isAmbientLight) sky.value.copy(o.color).multiplyScalar(o.intensity / Math.PI);
    });
  }

  const F = { fling, parts, KIND };
  F.init = (s, c) => {
    scene = s; cam = c; const map = { value: sheet() }, light = { sun, sunCol, sky, map, pixel, dim: dimU };
    softB = batch(1500, SPRITE, { ...light, nearFade: { value: 2.3 } }, 3); hotB = batch(1500, SPRITE, { ...light, nearFade: { value: 1.2 } }, 4); ground = batch(420, GROUND, {}, 2, { polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -8, side: THREE.DoubleSide });
    soft = pool(1400, softB); hot = pool(1200, hotB); buildMarks();
    chips = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.15 }), CHIPS); chips.frustumCulled = false; chips.receiveShadow = true; chips.instanceMatrix.setUsage(THREE.DynamicDrawUsage); chips.setColorAt(0, tint('#ffffff')); chips.instanceColor.setUsage(THREE.DynamicDrawUsage); chips.visible = false; chips.count = 0; scene.add(chips);
    bus.on('impact', impact); bus.on('wreck', wreck); bus.on('smash', smash); bus.on('splash', splash); bus.on('land', land); bus.on('clear', F.clear);
    bus.on('blast', e => { const p = e.pos, k = near(p.x, p.z); if (k) fireball(p.x, p.y + 0.4, p.z, 0, 0, k * 1.3, 1.5 * (e.size || 1)); });
    bus.on('surge', e => { if (!e.on) return; const c = e.car, p = c.seen || c.pos, k = near(p.x, p.z), x = PIPES[c.specId] || PIPES.tamarin; if (!k) return; v.set(0, x[1], x[2]).applyQuaternion(c.quat).add(p); put(hot, KIND.ember, v.x, v.y, v.z, c.vel.x, 0, c.vel.z, 0.8, 1, COLD); sparks(v.x, v.y, v.z, 10 * k, c.vel.x * 0.8, 0.6, c.vel.z * 0.8, 1.5, 0.8); });
    bus.on('respawn', e => { const f = state(e.car); lift(f); f.burn = 9; });
  };
  F.clear = () => { while (parts.length) drop(parts.length - 1); soft.n = hot.n = 0; cd.fill(0); md.fill(0); nextMark = 0; dirtyA = 0; dirtyB = MARKS - 1; for (const c of G.cars) lift(state(c)); };

  F.update = (sdt, rdt) => {
    if (!lit) readLight();
    T += sdt; dtNow = sdt; clock.value = T; thin = G.settings.quality === 'low' ? 0.55 : 1; cam.getWorldDirection(camDir); pixel.value = 2 / (cam.projectionMatrix.elements[5] * innerHeight);
    if (sdt > 0) { v.copy(cam.position).sub(camWas); if (v.length() < 130 * sdt + 0.4) camVel.lerp(v.multiplyScalar(1 / sdt), ease(9, sdt)); else camVel.set(0, 0, 0); } camWas.copy(cam.position);
    if ((tunnelT -= rdt) < 0) { tunnelT = 0.3; const w = World.nearest(cam.position.x, cam.position.z); inTunnel = !!(w && w.e.tunnel && w.dist < 4); } dim += ((inTunnel ? 0.06 : 1) - dim) * ease(6, rdt); dimU.value = dim;
    run(soft, sdt); run(hot, sdt); runChips(sdt); runParts(sdt); ground.used = 0;
    for (const c of G.cars) car(c, sdt); for (const c of G.traffic) car(c, sdt); streaks();
    flush(softB); flush(hotB); flush(ground);
    if (dirtyB >= 0) { marks.visible = true; upload(markBuf, markRange, dirtyA * STRIDE, (dirtyB - dirtyA + 1) * STRIDE); dirtyA = MARKS; dirtyB = -1; }
  };
  F.stats = () => ({ soft: soft.n, hot: hot.n, ground: ground.used, chips: chips.count, parts: parts.length });
  return F;
})();
