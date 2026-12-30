'use strict';
// Puts the simulation on screen: car models, traffic, camera, the crash inset, and the final picture pass.
// Reads the simulation, never changes it (except p.camYaw, which tells rules.js what "left" means while you tumble).

const View = (() => {
  const V3 = THREE.Vector3, Q4 = THREE.Quaternion, W = { alpha: 1, info: {} };
  let renderer, scene, cam, pipCam, target, pipTarget, post, postScene, postCam, base = 1, scale = 1, blur = 0;
  const a = new V3(), b = new V3(), d = new V3(), q = new Q4(), m4 = new THREE.Matrix4(), one = new V3(1, 1, 1), col = new THREE.Color(), dir = {};

  // ---- car bodies --------------------------------------------------------------------------------------------
  // Racers and wrecked traffic have a model of their own; ordinary traffic is drawn in one batch per type.
  const pools = {}, batches = {}, MAXWRECKS = 18; let wrecks = 0, kept = null;   // kept: the bodies of a running race, dents and all, while a replay plays
  function dress(c) {
    if (c.model) return;
    if (c.kind === 'traffic' && wrecks >= MAXWRECKS) return;   // plenty on screen already: it tumbles undented
    const look = c.kind === 'traffic' ? TRAFFIC_PAINTS[c.paint] : c.look || c.spec.paints[c.paint], pool = pools[c.specId] || (pools[c.specId] = []);
    c.model = pool.pop() || CarModels.build(c.specId, look); c.model.reset(); if (typeof look === 'string') c.model.setPaint(look); else c.model.setLook(look); c.model.root.visible = true; if (!c.model.root.parent) scene.add(c.model.root);
    if (c.kind === 'traffic') wrecks++;
  }
  function undress(c) { if (!c.model) return; c.model.root.visible = false; pools[c.specId].push(c.model); c.model = null; if (c.kind === 'traffic') wrecks--; }

  function pose(c) {
    const t = W.alpha; a.lerpVectors(c.prevPos, c.pos, t); q.slerpQuaternions(c.prevQuat, c.quat, t);
    (c.seen || (c.seen = new V3())).copy(a);
    const m = c.model; if (!m) return false;
    m.root.position.copy(a); m.root.quaternion.copy(q);
    if (!c.loose && !c.wrecked) {
      // The body leans out of corners and dips under braking; the wheels stay flat.
      const turn = c.sliding ? c.slideDir * 0.7 : c.steer * smooth(8, 40, c.speed);
      c.leanZ = (c.leanZ || 0) + (-turn * 0.055 - (c.leanZ || 0)) * 0.12; c.leanX = (c.leanX || 0) + ((c.brake ? 0.035 : c.throttle ? -0.018 : 0) - (c.surging ? 0.015 : 0) - (c.leanX || 0)) * 0.12;
      m.body.rotation.set(c.leanX, 0, c.leanZ);
    } else m.body.rotation.set(0, 0, 0);
    m.wheelsTo(c.spin, c.sliding ? c.slideDir * 0.35 : -c.steer * lerp(0.5, 0.12, smooth(5, 50, c.speed)));
    if (c.burnt && m.char) { const t = G.time - c.lit; m.char(c.burnt * smooth(0, c.burnt < 1 ? 1.6 : 0.2, t), 1 - smooth(0.4, 5, t)); }   // paint blackens, embers fade
    m.lights(c.brake > 0.05 ? 1 : 0, c.surging ? 1 : 0, true, c.blink || 0); m.detail(Math.abs(a.x - cam.position.x) + Math.abs(a.z - cam.position.z) < 75);
    return true;
  }

  // Where on the body a push from direction `dirv` lands, in the car's own space.
  function strike(c, pos, dirv, speed) {
    const m = c.model; if (!m || speed < 4) return;
    q.copy(c.quat).invert(); d.copy(dirv).applyQuaternion(q).normalize();
    if (pos === c.pos) { const k = Math.min(c.half.w / Math.max(1e-3, Math.abs(d.x)), c.half.l / Math.max(1e-3, Math.abs(d.z)), 6); b.set(-d.x * k, c.half.h * 0.42, -d.z * k); if (Math.abs(d.y) > 0.7) b.set((Math.random() - 0.5) * c.half.w * 1.6, d.y > 0 ? 0.25 : c.half.h, (Math.random() - 0.5) * c.half.l * 1.7); }
    else b.copy(pos).sub(c.pos).applyQuaternion(q);
    b.x = clamp(b.x, -c.half.w, c.half.w); b.z = clamp(b.z, -c.half.l, c.half.l); b.y = clamp(b.y, 0.2, c.half.h);
    m.dent(b, d, clamp(speed / 34, 0.1, 1));
    if (speed > 13 && Math.random() < speed / 40) { const part = m.partNear(b), mesh = part && m.detach(part); if (mesh) Fx.fling(mesh, c.vel, dirv, speed); }
    if (c.wrecked && speed > 16 && Math.random() < 0.3 && m.detachWheel) { const w = m.detachWheel(Math.random() * 4 | 0); if (w) Fx.fling(w, c.vel, dirv, speed * 1.2); }
  }

  function traffic() {
    for (const id in batches) batches[id].count = 0;
    for (const c of G.traffic) {
      if (c.loose) dress(c); if (pose(c)) continue;
      const s = batches[c.specId], i = s.count++; m4.compose(a, q, one); s.setMatrixAt(i, m4); s.setColorAt(i, col.set(TRAFFIC_PAINTS[c.paint])); s.setBlinkAt(i, c.blink || 0);
    }
    for (const id in batches) { const s = batches[id]; s.instanceMatrix.needsUpdate = s.blink.needsUpdate = true; if (s.instanceColor) s.instanceColor.needsUpdate = true; }
  }

  // ---- camera ------------------------------------------------------------------------------------------------
  const C = { yaw: 0, y: 0, fov: 54, trauma: 0, mode: 'chase', t: 0, spot: new V3(), eye: new V3(), look: new V3(), side: 1, pitch: 0, wide: 0 };
  const tanHalf = f => Math.tan(f * Math.PI / 360);

  function chase(p, rdt, sdt) {
    const fx = G.settings.camFx, v = Math.hypot(p.vel.x, p.vel.z), pos = p.seen, travel = v > 5 && p.speed > 0 ? Math.atan2(p.vel.x, p.vel.z) : p.yaw;
    // Follow the way the car is going, with a little of where its nose points, so a slide shows its flank but the road stays put.
    const want = travel + angleTo(travel, p.yaw) * 0.3; C.yaw += angleTo(C.yaw, want) * ease(lerp(5, 11, smooth(5, 40, v)), sdt); p.camYaw = C.yaw;
    const fast = Math.pow(clamp(v / 88, 0, 1.1), 1.4), surge = p.surging ? 1 : 0; C.wide += (surge - C.wide) * ease(surge ? 5 : 2.2, rdt);
    C.fov = 54 + (13 * fast + 11 * C.wide) * lerp(0.35, 1, fx);
    // As the view widens the camera moves in, so the car stays the same size and only the world stretches past it.
    const near = 6.3 * tanHalf(54) / tanHalf(C.fov) + (p.half.l - 2.2) * 0.9 + C.wide * 0.25, high = 1.75 + (p.half.h - 1.3) * 0.7 - 0.25 * fast;
    const back = G.input.back ? Math.PI : 0, s = Math.sin(C.yaw + back), k = Math.cos(C.yaw + back);
    C.y += (pos.y - C.y) * ease(p.grounded ? 22 : 9, sdt); if (Math.abs(C.y - pos.y) > 4) C.y = pos.y; C.pitch += ((p.grounded ? p.pitch : 0) - C.pitch) * ease(5, sdt);
    let dist = near; for (let i = 0; i < 6 && World.sdf(pos.x - s * dist, pos.z - k * dist) > -0.7; i++) dist *= 0.86;
    C.eye.set(pos.x - s * dist, C.y + high - Math.sin(C.pitch) * dist * (back ? -0.8 : 0.8), pos.z - k * dist);
    C.eye.y = Math.max(C.eye.y, World.h(C.eye.x, C.eye.z) + 0.75);
    C.look.set(pos.x + s * 9, C.y + 1.15 + Math.sin(C.pitch) * 9 * (back ? -0.8 : 0.8), pos.z + k * 9);
    blur += ((smooth(45, 85, v) * 0.45 + C.wide * 0.55) * fx - blur) * ease(5, rdt);
    shake((smooth(55, 90, v) * 0.010 + C.wide * 0.016) * fx);
  }

  // The eye trembles; the aim point does not, so the road ahead stays where it is.
  function shake(buzz) {
    const t = performance.now() / 1000, tr = C.trauma * C.trauma * G.settings.camFx, n = (f, o) => Math.sin(t * f + o) * Math.sin(t * f * 0.63 + o * 2.1), k = buzz + tr * 0.22;
    C.eye.x += n(61, 0) * k; C.eye.y += n(73, 2) * k; C.eye.z += n(67, 4) * k; C.roll = n(31, 1) * tr * 0.03;
  }

  const inside = v => { for (let i = 0; i < 8 && World.sdf(v.x, v.z) > -1.2; i++) { World.wallDir(v.x, v.z, dir); v.x -= dir.x * 1.6; v.z -= dir.z * 1.6; } v.y = Math.max(v.y, World.h(v.x, v.z) + 0.55); };

  // A wreck is filmed from the roadside ahead of it, then from a slow circle round it.
  function crashCam(c, rdt, S, small) {
    const pos = c.seen || c.pos; S.t += rdt;
    if (!S.on) {
      S.on = true; S.t = 0; S.side = Math.random() < 0.5 ? 1 : -1; const v = Math.hypot(c.vel.x, c.vel.z), h = v > 2 ? Math.atan2(c.vel.x, c.vel.z) : c.yaw, far = clamp(6 + v * 0.22, 7, 19);
      S.eye.set(pos.x + Math.sin(h) * far - Math.cos(h) * 4.6 * S.side, pos.y + 1.1, pos.z + Math.cos(h) * far + Math.sin(h) * 4.6 * S.side); inside(S.eye); S.look.copy(pos); S.look.y += 0.6; S.ang = Math.atan2(S.eye.x - pos.x, S.eye.z - pos.z); S.px = pos.x; S.pz = pos.z;
    }
    const pile = G.event && G.event.type === 'pileup' && !small, gap = Math.hypot(S.eye.x - pos.x, S.eye.z - pos.z);
    if (S.t > (small ? 9 : 1.35) || gap > 24) {   // circle in; turn back rather than go through a wall
      const r = pile ? 13 : c.wet ? 9 : 7.4, at = k => b.set(pos.x + Math.sin(k) * r, c.wet ? 4.2 : pos.y + (pile ? 5.5 : 2.1), pos.z + Math.cos(k) * r);
      at(S.ang); if (World.sdf(b.x, b.z) > -1.2) {   // against a wall already: swing to the open side
        let best = S.ang, bd = 1e9; for (let i = 0; i < 16; i++) { const k = i * Math.PI / 8; at(k); const off = Math.abs(angleTo(S.ang, k)) + (World.sdf(b.x, b.z) > -1.5 ? 50 : 0); if (off < bd) { bd = off; best = k; } }
        S.ang += angleTo(S.ang, best) * ease(3, rdt);
      } else { at(S.ang + 0.3 * S.side); if (World.sdf(b.x, b.z) > -1.5) S.side = -S.side; S.ang += rdt * 0.32 * S.side; }
      const w = at(S.ang); inside(w); S.eye.lerp(w, ease(2.6, rdt));
    }
    // A car thrown at the camera pushes it along instead of filling the picture with its floor.
    d.subVectors(S.eye, pos); const apart = d.length(), least = c.half.l + 2.6; if (apart < least) { if (apart < 0.1) d.set(0, 1, 0); S.eye.addScaledVector(d.normalize(), least - Math.min(apart, least)); inside(S.eye); }
    S.look.x += pos.x - S.px; S.look.z += pos.z - S.pz; S.px = pos.x; S.pz = pos.z;   // the aim travels with the wreck, then settles
    b.copy(pos); b.y = c.wet ? Math.max(b.y, -0.6) : b.y + 0.55; S.look.lerp(b, ease(11, rdt)); S.eye.y = Math.max(S.eye.y, World.h(S.eye.x, S.eye.z) + 0.5, c.wet ? 2.6 : 1);   // never under the sea
    return clamp(62 - gap * 1.1, 34, 60);
  }
  const crash = { eye: new V3(), look: new V3(), on: false, t: 0 }, inset = { eye: new V3(), look: new V3(), on: false, t: 0, car: null };

  function camera(rdt, sdt) {
    const p = G.player; if (!p) return; C.t += rdt; C.trauma = Math.max(0, C.trauma - rdt * 1.7); C.roll = 0; let shift = 0;
    if (Replay.on) {   // circle the one it happened to, at your own pace
      const s = Replay.subject(), v = Math.hypot(s.vel.x, s.vel.z), pos = s.seen || s.pos; if (v > 6 && !s.wrecked) C.pan = C.pan === undefined ? s.yaw : C.pan + angleTo(C.pan, Math.atan2(s.vel.x, s.vel.z)) * ease(2, sdt);
      const t = (C.pan || 0) + 2.5 + Replay.orbit + Replay.t * 0.12, r = 8.5 * Replay.zoom; b.set(pos.x + Math.sin(t) * r, pos.y + 1.2 + Replay.zoom * 1.5, pos.z + Math.cos(t) * r); inside(b); C.eye.copy(b); C.look.set(pos.x, pos.y + 0.7, pos.z); C.fov = 50; blur = 0; shake(0);
    } else if (G.state === 'menu') {   // the car on show, on the free side of the menu
      const el = document.getElementById('menu'), room = (W.w - (el && !el.hidden ? el.offsetWidth : 0)) / W.h;
      const t = Math.atan2(City.sunDir.x, City.sunDir.z) + Math.sin(C.t * 0.2) * 0.95, r = (3.6 + p.half.l * 2.1) * clamp(0.95 / room, 1, 2.6); C.eye.set(p.pos.x + Math.sin(t) * r, p.pos.y + 1.45, p.pos.z + Math.cos(t) * r);   // a slow walk to and fro on its sunlit side
      C.look.set(p.pos.x, p.pos.y + 0.75, p.pos.z); C.fov = 40; blur = 0;
    } else if (p.wrecked) { C.fov = crashCam(p, rdt, crash); C.eye.copy(crash.eye); C.look.copy(crash.look); blur *= 0.9; shake(0); }
    else {
      if (crash.on) { crash.on = false; C.yaw = p.yaw; C.y = p.pos.y; C.pitch = p.pitch; C.trauma = 0; }
      chase(p, rdt, G.state === 'countdown' ? rdt : sdt);
      if (G.state === 'countdown' && G.event) {   // swing from the nose to behind the car as the count runs down
        const u = smooth(3.2, 1.1, G.event.go), h = p.yaw + (1 - u) * 2.7, r = lerp(5, 6.5, u); if (u < 1) { b.set(p.seen.x - Math.sin(h) * r, p.seen.y + lerp(0.8, 1.75, u), p.seen.z - Math.cos(h) * r); inside(b); C.eye.lerpVectors(b, C.eye, u * u); C.look.lerp(b.set(p.seen.x, p.seen.y + 0.8, p.seen.z), 1 - u); }
      } else if (G.state === 'results') { const h = C.t * 0.2; b.set(p.seen.x + Math.sin(h) * 7, p.seen.y + 1.8, p.seen.z + Math.cos(h) * 7); inside(b); C.eye.copy(b); C.look.set(p.seen.x, p.seen.y + 0.7, p.seen.z); C.fov = 48; blur = 0; }
    }
    // Keep the subject in the middle of what the menu panel leaves free.
    if (!Replay.on && (G.state === 'menu' || G.state === 'results')) { const el = document.getElementById('menu'); if (el && !el.hidden) shift = -Math.min(0.42, el.offsetWidth / W.w / 2); }
    cam.position.copy(C.eye); cam.up.set(Math.sin(C.roll), Math.cos(C.roll), 0); cam.lookAt(C.look); cam.fov = C.fov;
    const w = W.w, h = W.h; if (shift) cam.setViewOffset(w, h, w * shift, 0, w, h); else if (cam.view) cam.clearViewOffset(); cam.updateProjectionMatrix();
  }

  // ---- picture -----------------------------------------------------------------------------------------------
  // One pass at the end: edge blur along the direction of travel, film response, a breath of colour and dark corners.
  const PASS = {
    uniforms: { map: { value: null }, blur: { value: 0 }, dark: { value: 0 }, slow: { value: 0 }, aspect: { value: 1.78 } },
    vertexShader: 'varying vec2 u; void main(){ u = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      varying vec2 u; uniform sampler2D map; uniform float blur, dark, slow, aspect;
      vec3 film(vec3 x){ x *= 0.82; return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
      void main(){
        vec2 c = u - vec2(0.5, 0.53); float r = length(c * vec2(aspect * 0.62, 1.0));
        float k = blur * smoothstep(0.26, 0.85, r) * 0.085;
        vec3 s = texture2D(map, u).rgb;
        if (k > 0.0005) {
          float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
          for (int i = 1; i < 12; i++) s += texture2D(map, u - c * k * (float(i) + j) * 0.32).rgb;
          s /= 12.0;
        }
        s = film(s);
        float l = dot(s, vec3(0.299, 0.587, 0.114));
        s = mix(s, s * vec3(1.03, 1.0, 0.95) + vec3(0.0, 0.006, 0.014) * (1.0 - l), 0.8);
        s = mix(s, vec3(l) * vec3(1.02, 0.99, 0.94), slow * 0.35);
        s *= 1.0 - (0.22 + slow * 0.25) * smoothstep(0.45, 1.05, r);
        s *= 1.0 - dark;
        gl_FragColor = vec4(mix(s * 12.92, 1.055 * pow(max(s, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, s)), 1.0);
      }`,
  };

  W.size = () => {
    W.w = Math.max(320, innerWidth); W.h = Math.max(200, innerHeight);
    const Qy = G.settings.quality, lim = Qy === 'low' ? 1280 * 720 : Qy === 'high' ? 2560 * 1440 : 1920 * 1080, dpr = Math.min(window.devicePixelRatio || 1, 2);
    base = Math.min(dpr, Math.sqrt(lim / (W.w * W.h))); const pr = Math.max(0.4, base * scale);
    renderer.setPixelRatio(pr); renderer.setSize(W.w, W.h, false); const x = Math.round(W.w * pr), y = Math.round(W.h * pr);
    if (target) target.dispose(); target = new THREE.WebGLRenderTarget(x, y, { type: THREE.HalfFloatType, samples: Qy === 'low' ? 0 : 4 });
    if (!pipTarget) pipTarget = new THREE.WebGLRenderTarget(512, 288, { type: THREE.HalfFloatType, samples: 2 });
    cam.aspect = W.w / W.h; W.pixels = [x, y];
  };
  // Hold the frame rate by giving up a little sharpness, and take it back when there is room. Called twice a second.
  let slowN = 0, fastN = 0, best = 0, before = 0, tried = 0, wait = 0;
  W.guard = fps => {
    best = Math.max(best, Math.min(fps, 60)); wait--;
    const set = v => { scale = clamp(v, 0.6, 1); slowN = fastN = 0; W.size(); };
    if (before) {   // did the last step down help? If not, the screen or the processor is the limit: put the sharpness back
      if (++tried >= 4) { const was = before; before = 0; if (fps < was * 1.04) { set(scale + 0.1); wait = 120; } }
    } else {
      slowN = fps < 51 ? slowN + 1 : 0; fastN = fps > best * 0.97 ? fastN + 1 : 0;
      if (slowN >= 3 && scale > 0.6 && wait <= 0) { before = fps; tried = 0; set(scale - 0.1); } else if (fastN > 16 && scale < 1) set(scale + 0.1);
    }
    W.scale = scale;
  };

  // Bodies for the first pile-up are made, dented and drawn once while loading; making them at the moment of impact stutters.
  function warm() {
    const made = [], f = new V3(0, 0, -1), at = new V3();
    for (const id of [...Object.keys(TRAFFIC), ...Object.keys(CARS)]) for (let i = 0; i < (TRAFFIC[id] ? 3 : 2); i++) {
      const m = CarModels.build(id, '#888888'); m.dent(at.set(0, 0.5, m.half.l), f, 0.3); m.root.position.set(made.length * 5 - 60, 0, -60); scene.add(m.root); made.push(m); (pools[id] || (pools[id] = [])).push(m);
    }
    // Everything else too, seen or not: the graphics chip prepares a mesh the first time it is really drawn, up to 0.2 s in the middle of a race.
    const was = []; scene.traverse(o => { if (!o.isMesh || o.parent !== scene && made.some(m => m.root === o.parent)) return; const g = o.geometry; was.push([o, o.visible, o.frustumCulled, o.count, g.instanceCount]); o.visible = true; o.frustumCulled = false; if (o.isInstancedMesh && !o.count) o.count = 1; if (g.instanceCount === 0) g.instanceCount = 1; });
    cam.position.set(0, 6, 60); cam.lookAt(0, 0, -60); cam.updateMatrixWorld();
    for (const t of [target, pipTarget]) { renderer.setRenderTarget(t); renderer.render(scene, cam); } renderer.setRenderTarget(null); post.uniforms.map.value = target.texture; renderer.render(postScene, postCam);
    renderer.getContext().readPixels(0, 0, 1, 1, 6408, 5121, new Uint8Array(4));   // wait until it is done
    for (const [o, v, f2, n, k] of was) { o.visible = v; o.frustumCulled = f2; if (o.isInstancedMesh) o.count = n; if (k !== undefined) o.geometry.instanceCount = k; }
    for (const m of made) { m.reset(); m.root.visible = false; }
  }

  W.init = canvas => {
    renderer = W.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false }); renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.toneMapping = THREE.NoToneMapping; renderer.info.autoReset = false;
    scene = W.scene = new THREE.Scene(); cam = W.cam = new THREE.PerspectiveCamera(54, 1.78, 0.25, 2600); pipCam = new THREE.PerspectiveCamera(46, 16 / 9, 0.25, 900);
    post = new THREE.ShaderMaterial(Object.assign(PASS, { depthTest: false, depthWrite: false })); postScene = new THREE.Scene(); postCam = new THREE.Camera(); const tri = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), post); tri.frustumCulled = false; postScene.add(tri);
    W.size(); addEventListener('resize', W.size);
    City.build(scene, renderer, G.settings.quality);
    canvas.addEventListener('webglcontextrestored', () => { City.relight(); W.size(); });   // sleep or a driver restart empties the graphics memory; the sky light is drawn only once, so draw it again
    for (const id in TRAFFIC) { const s = batches[id] = CarModels.instanced(id, 70); s.frustumCulled = false; s.count = 0; scene.add(s); }
    Fx.init(scene, cam);
    warm();

    bus.on('impact', e => {
      strike(e.car, e.pos, e.dir, e.speed); if (e.other && e.other.model) strike(e.other, e.pos, d.copy(e.dir).negate().clone(), e.speed);
      if (e.car === G.player) C.trauma = Math.min(1, C.trauma + e.speed / 45);
    });
    bus.on('wreck', e => {   // the big one: crush where it hit, and throw a few parts
      const c = e.car; dress(c); const s = clamp(c.wreckSpeed / 60, 0.4, 1), f = new V3(); if (!c.model || e.how === 'water') return;
      for (let i = 0; i < 3; i++) { f.set((Math.random() - 0.5) * 0.8, 0.15, -1).normalize(); c.model.dent(b.set((Math.random() - 0.5) * c.half.w * 1.7, 0.35 + Math.random() * 0.5, c.half.l * (0.98 - i * 0.12)), f, s * (1 - i * 0.2)); }
      const off = ['frontBumper', 'hood', Math.random() < 0.5 ? 'doorL' : 'doorR', 'rearBumper', 'wing', Math.random() < 0.5 ? 'mirrorL' : 'mirrorR']; if (s > 0.75) off.push('boot', 'skirtL', 'skirtR', ['wheelFL', 'wheelFR', 'wheelRL', 'wheelRR'][Math.random() * 4 | 0]);   // the harder it went, the less of it is left
      for (const part of off) if (Math.random() < 0.35 + s * 0.4) { const m = c.model.detach(part); if (m) Fx.fling(m, c.vel, UP, c.wreckSpeed * (0.5 + Math.random() * 0.4)); }
    });
    bus.on('wreck', e => { const c = e.car; if (e.how !== 'water' && !c.burnt) { c.burnt = 0.6; c.lit = G.time; } });
    bus.on('blast', e => { for (const c of [e.car, ...G.traffic, ...G.cars.filter(o => o.wrecked)]) if (Math.hypot(c.pos.x - e.pos.x, c.pos.z - e.pos.z) < 14 * (e.size || 1) && c.burnt !== 1) { c.burnt = 1; c.lit = G.time; } });
    bus.on('respawn', e => { const c = e.car; c.burnt = 0; if (c.model) { c.model.reset(); c.model.root.visible = true; } if (c === G.player) crash.on = false; if (inset.car === c) inset.car = null; });
    bus.on('replay', e => { C.pan = undefined; C.trauma = 0; if (e.on || !kept) return; for (const [c, m] of kept) { c.model = m; m.root.visible = true; if (c.kind === 'traffic') wrecks++; } kept = null; });
    bus.on('scrap', e => { if (e.by === G.player && !G.player.wrecked) { inset.car = e.victim; inset.on = false; inset.left = 1.9; inset.label = e.label; Hud.pip(true, e.label); } });
    bus.on('gone', e => undress(e.car)); bus.on('clear', () => { if (Replay.on && !kept) kept = [...G.cars, ...G.traffic].filter(c => c.model).map(c => { const m = c.model; m.root.visible = false; c.model = null; return [c, m]; }); for (const c of [...G.cars, ...G.traffic]) undress(c); for (const id in pools) for (const m of pools[id]) m.root.visible = false; wrecks = 0; crash.on = false; inset.car = null; Hud.pip(false); });
    bus.on('state', e => { if (e.state === 'countdown' || e.state === 'free' || e.state === 'menu') { const p = G.player; if (p) { C.yaw = p.yaw; C.y = p.pos.y; C.pitch = 0; C.wide = 0; } } });
    bus.on('mend', () => City.restore()); bus.on('smash', e => City.smash(e.kind, e.item.id));
  };
  const UP = new V3(0, 1, 0);
  W.trauma = n => { C.trauma = Math.min(1, C.trauma + n); };
  W.C = C;

  // rdt: real seconds since the last picture. sdt: simulated seconds.
  W.draw = (rdt, sdt) => {
    for (const c of G.cars) { dress(c); pose(c); } traffic();
    camera(rdt, sdt); City.update(sdt, cam); Fx.update(sdt, rdt);
    renderer.info.reset();
    renderer.setRenderTarget(target); renderer.render(scene, cam);
    W.info = { calls: renderer.info.render.calls, tris: renderer.info.render.triangles };
    const pip = inset.car && inset.left > 0 && !G.player.wrecked, u = PASS.uniforms;
    if (pip) {
      inset.left -= rdt; pipCam.fov = crashCam(inset.car, rdt * 0.6, inset, true); pipCam.position.copy(inset.eye); pipCam.lookAt(inset.look); pipCam.updateProjectionMatrix();
      const auto = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false; renderer.setRenderTarget(pipTarget); renderer.render(scene, pipCam); renderer.shadowMap.autoUpdate = auto;
    } else if (inset.car) { inset.car = null; Hud.pip(false); }
    renderer.setRenderTarget(null); u.map.value = target.texture; u.blur.value = blur; u.dark.value = W.dark || 0; u.aspect.value = W.w / W.h; u.slow.value += ((G.timeScale < 0.6 && G.player && G.player.wrecked ? 1 : 0) - u.slow.value) * ease(6, rdt); renderer.render(postScene, postCam);
    if (pip) {
      const el = document.getElementById('pip'), r = el && el.getBoundingClientRect();
      if (r && r.width > 4) { const keep = u.slow.value; u.map.value = pipTarget.texture; u.blur.value = 0; u.slow.value = 0; renderer.autoClear = false; renderer.setScissorTest(true); renderer.setViewport(r.left, W.h - r.bottom, r.width, r.height); renderer.setScissor(r.left, W.h - r.bottom, r.width, r.height); renderer.render(postScene, postCam); renderer.setScissorTest(false); renderer.setViewport(0, 0, W.w, W.h); renderer.autoClear = true; u.slow.value = keep; }
    }
    W.info.all = renderer.info.render.calls; W.info.fov = C.fov;
  };
  return W;
})();
