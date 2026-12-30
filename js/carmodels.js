'use strict';
// Cars built in code: five racers and six kinds of traffic, all sharing one shader, with crush damage and parts that come off.
//
// How a car is made: the lower body is a unit box bent into shape by small profile curves (sill, shoulder, plan width, side section),
// the glasshouse is a second bent box standing on it, and lamps, grilles and trim are strips laid on those surfaces. Only the left
// half (+x) is modelled, then mirrored. A car faces +z, so its left side is +x.
//
// Every vertex carries: colour (square root of linear, alpha = 1 - damage), aMat = roughness, metalness, lamp kind / 3, surface code,
// and aRest = where it was before any damage, so liveries and scratches stay on the panel when it buckles or flies off.
//
// Wings, body kits and hoods are all in the one body mesh as separate runs of the index; a look only chooses which runs are drawn.

const CarModels = (() => {
  const V3 = THREE.Vector3;
  const PARTS = ['body', 'hood', 'boot', 'frontBumper', 'rearBumper', 'doorL', 'doorR', 'wing', 'bed', 'mirrorL', 'mirrorR', 'skirtL', 'skirtR', 'rack'];
  const WHEELS = ['wheelFL', 'wheelFR', 'wheelRL', 'wheelRR'];
  // Which look a triangle belongs to; 0 is always there.
  const WEAR = { wing1: 1, wing2: 2, wing3: 3, kit0: 4, kit1: 5, kit2: 6, hood0: 7, hood1: 8, hood2: 9, driver: 10 };
  const worn = (v, l) => !v || (v < 4 ? v === l.wing : v < 7 ? v - 4 === l.kit : v < 10 ? v - 7 === l.hood : !l.empty);
  const PANE = { none: 0, front: 1, rear: 2, left: 3, right: 4 };
  const GAP = 0.0065;                       // half the width of a shut line
  const CREASE = Math.cos(37 * Math.PI / 180);

  // ---------------------------------------------------------------- materials
  // [colour, roughness, metalness, lamp kind, surface code]. Lamp kind: 1 headlamp, 2 tail lamp, 3 exhaust glow.
  // Surface code: 1 paint, 0.8 second colour, 0.6 rim paint, 0.4 glass, 0.25 black roof that still takes stripes and numbers, 0.13 indicator.
  const MAT = {
    second: ['#ffffff', 0.36, 0.12, 0, 0.8],
    rim: ['#ffffff', 0.3, 0.6, 0, 0.6],
    turn: ['#a8560f', 0.2, 0, 0, 0.13],
    roofBlack: ['#0c0e10', 0.14, 0, 0, 0.25],
    leather: ['#4a3224', 0.62, 0, 0, 0],
    helmet: ['#d9d4c6', 0.2, 0, 0, 0],
    overall: ['#2c3238', 0.85, 0, 0, 0],
    silver: ['#d6cebe', 0.26, 0.6, 0, 0],
    band: ['#b0241a', 0.4, 0, 0, 0],
    hazard: ['#e0701a', 0.5, 0, 0, 0],
    paint: ['#ffffff', 0.36, 0.12, 0, 1],
    paintDk: ['#8a8a8a', 0.4, 0.12, 0, 1],
    cream: ['#e4d9bd', 0.36, 0.05, 0, 0],
    green: ['#173a2f', 0.32, 0.2, 0, 0],
    white: ['#d9d8d2', 0.5, 0, 0, 0],
    gloss: ['#0c0e10', 0.14, 0, 0, 0],
    trim: ['#17191b', 0.55, 0, 0, 0],
    clad: ['#202325', 0.72, 0, 0, 0],
    gap: ['#050506', 1, 1, 0, 0],           // black metal has no highlight at all, so it reads as a hole
    under: ['#0d0e0f', 0.9, 0.7, 0, 0],
    mesh: ['#0a0b0c', 0.6, 0.6, 0, 0],
    glass: ['#3a464b', 0.06, 0.55, 0, 0.4],
    steel: ['#8d9296', 0.36, 0.9, 0, 0],
    alloy: ['#b9bdc0', 0.3, 0.85, 0, 0],
    dark: ['#3a3e42', 0.35, 0.85, 0, 0],
    bronze: ['#8a6a3c', 0.34, 0.85, 0, 0],
    chrome: ['#dfe3e6', 0.1, 1, 0, 0],
    rubber: ['#141414', 0.85, 0, 0, 0],
    disc: ['#77797b', 0.45, 0.9, 0, 0],
    head: ['#d8dde0', 0.12, 0.35, 1, 0],
    lens: ['#5d676c', 0.08, 0.6, 0, 0],
    tail: ['#8f0f0c', 0.16, 0, 2, 0],
    ruby: ['#4a0a0a', 0.12, 0.1, 0, 0],
    amber: ['#b85a10', 0.2, 0, 0, 0],
    pipe: ['#0a0808', 0.9, 0.9, 3, 0],
    plate: ['#e8c94a', 0.45, 0, 0, 0],
    seat: ['#3b2a20', 0.8, 0, 0, 0],
    engine: ['#5b5f61', 0.5, 0.7, 0, 0],
    rust: ['#5a3a28', 0.8, 0.3, 0, 0],
    timber: ['#5b4632', 0.85, 0, 0, 0],
    pan: ['#484b4e', 0.66, 0.25, 0, 0],     // floor pan, and the pressings and arms under it
    frame: ['#6f7376', 0.52, 0.45, 0, 0],
  };
  // Wheel parts that take part in the speed blur: spokes sink away and the disc behind them comes forward as a smear of the rim colour.
  // They are marked with lamp kinds below a half, which light nothing.
  const SPOKE = 0.42, SMEAR = 0.18;
  for (const m of ['rim', 'dark']) { MAT[m + 'Spoke'] = [MAT[m][0], MAT[m][1], MAT[m][2], SPOKE, MAT[m][4]]; MAT[m + 'Smear'] = [MAT[m][0], 0.55, 0.5, SMEAR, MAT[m][4]]; }
  const MNAME = Object.keys(MAT), MID = {};
  const MDATA = MNAME.map((n, i) => {
    MID[n] = i;
    const [hex, r, m, k, p] = MAT[n], c = new THREE.Color(hex);
    return { c: [Math.sqrt(c.r), Math.sqrt(c.g), Math.sqrt(c.b)], a: [r, m, k / 3, p] };
  });

  const live = new Set();                   // every material in use, so the reflection strength can be changed in one call
  let envIntensity = 0.55;   // more washes the paint out to pastel under this sky
  // Digits for the race number, drawn once. No mipmaps: each digit is cut out of the strip, and mipmaps would bleed across the cuts.
  const digits = { value: null };
  function drawDigits() {
    const c = document.createElement('canvas'), g = c.getContext('2d'); c.width = 640; c.height = 96;
    g.fillStyle = '#000'; g.fillRect(0, 0, 640, 96); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'bold 92px Bahnschrift, "DIN Alternate", "Roboto Condensed", "Arial Narrow", sans-serif';
    for (let i = 0; i < 10; i++) g.fillText(i, i * 64 + 32, 52, 58);
    digits.value = new THREE.CanvasTexture(c); digits.value.generateMipmaps = false; digits.value.minFilter = THREE.LinearFilter;
  }
  function hook(shader) {
    if (!digits.value) drawDigits();
    Object.assign(shader.uniforms, this.userData, { uDigits: digits });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 aMat; attribute vec3 aRest; uniform vec3 uRim; uniform float uBlur, uBlink; varying vec4 vMat; varying vec4 vRest; varying vec3 vRay; varying float vTurn;
        #ifdef USE_INSTANCING
          attribute float aBlink;
        #endif`)
      .replace('#include <color_vertex>', `
        vColor = vec4(color.rgb * color.rgb, color.a);
        #ifdef USE_INSTANCING_COLOR
          if (aMat.w > 0.9) vColor.rgb *= instanceColor;
        #endif
        if (aMat.w > 0.5 && aMat.w < 0.7) vColor.rgb *= uRim;
        vMat = aMat; vRest = vec4(aRest, aMat.w);
        float side = uBlink;
        mat4 seen = modelViewMatrix;
        #ifdef USE_INSTANCING
          side = aBlink; seen = modelViewMatrix * instanceMatrix;
        #endif
        vTurn = abs(aMat.w - 0.13) < 0.05 ? max(0.0, -side * sign(aRest.x)) : 0.0;
        vRay = aMat.w > 0.3 && aMat.w < 0.5 ? position - (inverse(seen) * vec4(0.0, 0.0, 0.0, 1.0)).xyz : vec3(0.0, 0.0, 1.0);
        if (abs(aMat.z * 3.0 - 0.18) < 0.05) { vColor.rgb *= uBlur * 0.3; vMat.y = mix(1.0, aMat.y, uBlur); }`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        if (abs(aMat.z * 3.0 - 0.18) < 0.05) transformed.x += sign(normal.x) * 0.13 * uBlur;
        else if (abs(aMat.z * 3.0 - 0.42) < 0.05) transformed.x -= sign(position.x) * 0.07 * uBlur;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 uLamp, uPaint, uSecond, uInk, uSize; uniform vec2 uChar; uniform vec4 uFinish, uLine, uMark, uCab, uLook;
        uniform sampler2D uDigits; varying vec4 vMat; varying vec4 vRest; varying vec3 vRay; varying float vTurn;
        #define vObj vRest.xyz
        float cmEdge(float v) { return clamp(v / max(fwidth(v), 1e-5) + 0.5, 0.0, 1.0); }          // 0 to 1 across one pixel at v = 0
        float cmBand(float v, float a, float b) { return cmEdge(v - a) * cmEdge(b - v); }
        float cmBelt(float z) { return uLine.x + z * (uLine.y + z * uLine.z); }                     // height of the shoulder along the car
        // Race number inside a disc: x = ink, y = disc. q: position on the disc, radius 1.
        vec2 cmNumber(vec2 q) {
          vec2 t = vec2(q.x / 1.5 + 0.5, q.y / 1.2 + 0.5), o = vec2(0.0, cmEdge(1.0 - length(q)));
          float two = step(9.5, uLook.y), u = two > 0.5 ? t.x * 2.0 : t.x * 2.0 - 0.5, k = floor(u);
          if (u >= 0.0 && u < 1.0 + two && t.y > 0.0 && t.y < 1.0) {
            float n = two > 0.5 && k < 0.5 ? floor(uLook.y / 10.0) : mod(uLook.y, 10.0);
            o.x = smoothstep(0.35, 0.65, textureLod(uDigits, vec2((n + clamp(u - k, 0.02, 0.98)) / 10.0, t.y), 0.0).r);
          }
          return o;
        }
        // How much of the second colour a point wears (x), and of the number's ink (y). n: which way the undamaged panel faces.
        vec2 cmLivery(vec3 p, vec3 n) {
          float kind = uLook.x, belt = cmBelt(p.z), t = p.z / uSize.z, x = abs(p.x), h = p.y / belt;
          if (kind < 1.5) {                                                                       // centre stripes, with a hairline outside
            float k = uSize.x * mix(1.0, 0.86, smoothstep(-0.2, 1.0, t));
            return vec2(max(cmBand(x, 0.055 * k, 0.25 * k), cmBand(x, 0.29 * k, 0.315 * k)), 0.0);
          }
          if (kind < 2.5) {                                                                       // two-tone: lower body and roof
            float y = h - 0.6 - 0.07 * smoothstep(0.7, -0.9, t) - uLook.w * step(p.z, -0.65);
            float roof = cmEdge(p.y - mix(belt, uLine.w, 0.86));
            return vec2(max(max(cmEdge(-y), cmBand(y, 0.028, 0.045)), roof), 0.0);
          }
          if (kind < 3.5) {                                                                       // side flash: a blade that widens over the haunch
            float s = clamp((0.72 - t) / 1.72, 0.0, 1.0), mid = mix(0.6, 0.98, s * s), half_ = 0.3 * pow(s, 1.25);
            float blade = cmBand(h, mid - half_ * 0.75, mid + half_), cut = p.z + p.y * 0.75;
            float slits = max(cmBand(cut, uMark.x + 0.34, uMark.x + 0.40), max(cmBand(cut, uMark.x + 0.52, uMark.x + 0.56), cmBand(cut, uMark.x + 0.68, uMark.x + 0.71)));
            return vec2(blade * (1.0 - slits) * cmEdge(x - 0.6 * uSize.x) * max(cmEdge(1.03 - h), step(0.45, n.y)), 0.0);   // over the haunch, but not up the pillars
          }
          if (kind < 4.5) {                                                                       // race number on doors, hood and roof, over one offset band
            float r = min(0.31 * belt, 0.27); vec2 o = vec2(cmBand(-p.x, 0.42 * uSize.x, 0.62 * uSize.x) * step(0.2, abs(n.y) + abs(n.z)) * step(abs(n.x), 0.75), 0.0), d = vec2(0.0);
            if (abs(n.x) > 0.6) { d = cmNumber(vec2(-(p.z - uMark.x) * sign(p.x), p.y - uMark.y) / r); o.x = max(o.x, cmBand(h, 0.2, 0.27)); }
            else if (n.y > 0.5) { d = cmNumber(vec2(-p.x, p.z - uMark.w) / 0.36); vec2 e = cmNumber(vec2(p.x, -(p.z - uMark.z)) / 0.27); d = max(d, e); }
            o.x = max(o.x, d.y); return vec2(o.x, d.x * d.y);
          }
          vec3 a = abs(n); vec2 c = a.x > a.y && a.x > a.z ? p.zy : a.y > a.z ? p.zx : p.xy;      // broken checks, thinning toward the nose
          c = c / 0.135 + vec2(0.0, 0.5); vec2 i = floor(c), f = fract(c);
          float on = mod(i.x + i.y, 2.0), fade = smoothstep(-0.75, 0.35, t + (h - 0.7) * 0.25), keep = step(fade * 1.08, fract(sin(dot(i, vec2(12.99, 78.23))) * 43758.5));
          float line = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
          return vec2(on * keep * cmEdge(line - 0.02), 0.0);
        }
        float cmHash(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float cmNoise(vec3 x) {
          vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(cmHash(i), cmHash(i + vec3(1,0,0)), f.x), mix(cmHash(i + vec3(0,1,0)), cmHash(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(cmHash(i + vec3(0,0,1)), cmHash(i + vec3(1,0,1)), f.x), mix(cmHash(i + vec3(0,1,1)), cmHash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }`)
      // Damage: paint darkens, then breaks through to primer and bare metal along ragged edges.
      .replace('#include <color_fragment>', `
        vec3 shown = vColor.rgb; float code = vRest.w, coated = step(0.7, code), interior = 0.0;
        vec3 restN = normalize(cross(dFdx(vObj), dFdy(vObj)) + 1e-9);
        if (coated > 0.5) {
          vec3 skin = code > 0.9 ? uPaint : uSecond;
          if (uLook.x > 0.5 && code > 0.9) { vec2 l = cmLivery(vObj, restN); skin = mix(mix(skin, uSecond, l.x), uInk, l.y); }
          diffuseColor.rgb *= skin;
        } else if (code > 0.2 && code < 0.3 && uLook.x > 0.5 && uLook.x < 4.5) {
          vec2 l = cmLivery(vObj, restN); shown = mix(mix(vColor.rgb, uSecond, l.x), uInk, l.y);
        }
        diffuseColor.rgb *= shown;
        float dmg = clamp(1.0 - vColor.a, 0.0, 1.0), bare = 0.0, grime = 0.0;
        if (dmg > 0.01) {
          float n1 = cmNoise(vObj * 9.0), n2 = cmNoise(vObj * vec3(31.0, 47.0, 31.0));
          // Scrapes first: long scratches along the panel through to primer and metal. Whole patches of paint only go with a real wreck.
          vec3 along = abs(restN.x) > 0.6 ? vec3(20.0, 85.0, 3.2) : abs(restN.y) > 0.6 ? vec3(60.0, 20.0, 4.0) : vec3(3.2, 85.0, 20.0);
          float scrape = smoothstep(0.62, 0.74, cmNoise(vObj * along) * 0.75 + n1 * 0.35) * smoothstep(0.08, 0.4, dmg);
          bare = max(scrape * 0.9, smoothstep(0.74, 0.88, dmg * 0.72 + (n1 * 0.6 + n2 * 0.4 - 0.5) * 0.9)) * coated;
          grime = dmg * (0.35 + 0.5 * n2);
          diffuseColor.rgb = mix(diffuseColor.rgb * (1.0 - 0.6 * grime), mix(vec3(0.17, 0.165, 0.16), vec3(0.34, 0.33, 0.31), scrape) * (0.5 + n2), bare);
        }
        // Clear glass: follow the eye into the cabin. It meets a seat or the driver, a dark trim, or leaves by the far window.
        if (code > 0.3 && code < 0.5 && uCab.w > 0.5) {
          vec3 o = vObj, d = normalize(vRay + 1e-6), hi = vec3(uSize.x * 0.74, uLine.w - 0.03, uCab.y), lo = vec3(-hi.x, uCab.z - 0.35, uCab.x);
          vec3 far_ = (mix(lo, hi, step(0.0, d)) - o) / (abs(d) + 1e-5) * sign(d); float out_ = max(0.0, min(far_.x, min(far_.y, far_.z)));
          vec3 e = o + d * out_, room = vec3(0.012, 0.013, 0.014) + 0.02 * smoothstep(lo.y, hi.y, e.y);
          if (e.y > uCab.z + 0.03 && e.y < uLine.w - 0.07) room = vec3(0.2, 0.215, 0.21);
          float zs = mix(uCab.x, uCab.y, 0.5), ts = (zs - o.z) / d.z;
          if (ts > 0.0 && ts < out_ + 0.1) {
            vec2 s = (o + d * ts).xy; s.x = abs(s.x) - 0.36 * uSize.x;
            float rise = s.y - uCab.z, seat = max(step(abs(s.x), 0.21) * step(rise, 0.06), step(length(vec2(s.x, max(abs(rise - 0.13) - 0.04, 0.0))), 0.115));
            room = mix(room, vec3(0.02, 0.017, 0.015), seat);
          }
          float td = (zs + 0.14 - o.z) / d.z;
          if (td > 0.0 && td < out_ + 0.1) {
            vec2 s = (o + d * td).xy - vec2(0.36 * uSize.x, uCab.z + 0.14);
            if (length(s) < 0.125) room = mix(vec3(0.24, 0.23, 0.2), vec3(0.03), step(abs(s.y - 0.0), 0.03) * step(d.z, 0.0));
          }
          interior = 1.0 - dmg; diffuseColor.rgb = mix(diffuseColor.rgb, room * uLook.z, interior);
        }
        // Brushed rings on the blurred wheel, so it reads as spinning metal and not a plate.
        if (abs(vMat.z * 3.0 - 0.18) < 0.05) diffuseColor.rgb *= 0.3 + 1.5 * cmNoise(vec3(length(vObj.yz) * 38.0, 0.5, 0.5));
        // Fire: soot spreads in patches, with pale ash along its edges and in flecks.
        float burn = 0.0, ember = 0.0;
        if (uChar.x > 0.002) {
          float c1 = cmNoise(vObj * 2.3), c2 = cmNoise(vObj * 11.0), c3 = cmNoise(vObj * vec3(43.0, 57.0, 43.0)), edge = c1 * 0.65 + c2 * 0.35;
          burn = smoothstep(edge, edge + 0.2, uChar.x * 1.2) * min(1.0, uChar.x * 6.0);
          float ash = max(burn * (1.0 - burn) * 2.6, burn * smoothstep(0.35, 0.95, c1 * 0.6 + c2 * 0.15 + c3 * 0.25) * 0.55);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.013, 0.012, 0.011) * (0.6 + c3), burn * 0.97);
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.085, 0.06, 0.043), vec3(0.15, 0.14, 0.128), c3), min(1.0, ash) * 0.6);
          ember = burn * uChar.y * smoothstep(0.52, 0.8, c1) * (pow(1.0 - abs(c2 * 2.0 - 1.0), 14.0) * (0.3 + 0.7 * c3) + dmg * 0.1 * c3);
        }`)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = mix(vMat.x, uFinish.x, coated); roughnessFactor = mix(roughnessFactor, max(roughnessFactor, 0.62), max(dmg * 0.8, bare)); roughnessFactor = mix(roughnessFactor, 0.96, burn);`)
      .replace('#include <metalnessmap_fragment>', `
        float metalnessFactor = mix(vMat.y, uFinish.y, coated); if (interior > 0.0) metalnessFactor = 0.12; metalnessFactor = mix(metalnessFactor, 0.75, bare) * (1.0 - burn);`)
      // Buckled sheet shows flat facets and sharp folds, so lean on the true face normal where the panel is crushed.
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (dmg > 0.01) {
          vec3 facet = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
          float e = 0.02, h = cmNoise(vObj * 14.0);
          vec3 g = vec3(cmNoise((vObj + vec3(e,0,0)) * 14.0), cmNoise((vObj + vec3(0,e,0)) * 14.0), cmNoise((vObj + vec3(0,0,e)) * 14.0)) - h;
          normal = normalize(mix(normal, facet, dmg * 0.75) - (viewMatrix * vec4(g, 0.0)).xyz * dmg * 0.9);
        }`)
      .replace('#include <emissivemap_fragment>', `
        float kind = floor(vMat.z * 3.0 + 0.5), rib = vObj.x * 260.0;
        float lens = 0.8 + 0.35 * cos(rib) * clamp(1.0 - fwidth(rib) * 0.4, 0.0, 1.0);
        if (kind > 2.5) totalEmissiveRadiance += vec3(1.0, 0.27, 0.05) * uLamp.z;
        else if (kind > 1.5) totalEmissiveRadiance += vec3(1.0, 0.008, 0.004) * lens * uLamp.y;
        else if (kind > 0.5) totalEmissiveRadiance += vec3(1.0, 0.84, 0.6) * lens * uLamp.x;
        totalEmissiveRadiance += vec3(1.0, 0.42, 0.03) * vTurn * 1.7;
        totalEmissiveRadiance = totalEmissiveRadiance * (1.0 - burn) + vec3(1.0, 0.2, 0.025) * ember * 0.75;`)
      // Lacquer: a second, sharp reflection over the paint.
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
          float coat = max(coated * uFinish.z, interior) * (1.0 - min(1.0, dmg * 1.6)) * (1.0 - burn);
          if (coat > 0.01) {
            float fr = 0.045 + 0.955 * pow(1.0 - saturate(dot(geometryNormal, geometryViewDir)), 5.0);
            reflectedLight.indirectSpecular += coat * fr * getIBLRadiance(geometryViewDir, geometryNormal, 0.07);
          }
        #endif`)
      // Paint must match its swatch under an orange sun and a blue shade alike. So the light on it keeps its warmth only in part,
      // and the range between sun and shade is narrowed. Reflections still carry the full colour of the evening.
      .replace('vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;', `
        vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
        if (coated > 0.5) {
          totalDiffuse = reflectedLight.directDiffuse * 0.42 + reflectedLight.indirectDiffuse * 4.2;
          reflectedLight.indirectSpecular *= mix(0.28, 1.0, bare);
          vec3 fall = totalDiffuse / max(material.diffuseColor, vec3(0.002));
          float even = dot(fall, vec3(0.2126, 0.7152, 0.0722)) + 0.0001;
          totalDiffuse = material.diffuseColor * mix(fall, vec3(even), 0.85) * pow(even, -0.2);
          if (uFinish.w > 0.5) {
            // Metallic: bright where it faces you, deep where it turns away, with flakes that catch the light close up.
            float face = saturate(dot(normal, normalize(vViewPosition))), grain = 420.0 * length(fwidth(vObj));
            float flake = pow(cmNoise(vObj * 420.0), 5.0) * clamp(1.5 - grain, 0.0, 1.0) * (1.0 - bare);
            totalDiffuse *= mix(0.5, 1.5, face * face) * (1.0 + flake * 5.0);
          }
        }`);
  }
  const FINISH = { gloss: [0.36, 0.12, 1, 0], metal: [0.34, 0.3, 0.85, 1], matt: [0.8, 0, 0.04, 0] };   // roughness, metalness, lacquer, flake
  // One shader program for all of them; a copy per car only holds its own paint and lamp levels.
  function makeMaterial() {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, envMapIntensity: envIntensity });
    const u = value => ({ value }), v4 = (...q) => u(new THREE.Vector4(...q)), rgb = h => u(new THREE.Color(h));
    m.userData = {
      uPaint: rgb('#ffffff'), uSecond: rgb('#23262b'), uInk: rgb('#ffffff'), uRim: rgb(MAT.alloy[0]), uLamp: u(new V3(0.35, 0.5, 0)), uChar: u(new THREE.Vector2(0, 0)), uBlur: u(0), uBlink: u(0),
      uFinish: v4(...FINISH.gloss),
      uLook: v4(0, 7, 1, 0),                // livery, race number, how much light the glass lets through, how much higher two-tone splits behind the cab
      uSize: u(new V3(1, 1, 2)), uLine: v4(0.9, 0, 0, 1.3), uMark: v4(0, 0.5, 1.3, 0), uCab: v4(0, 0, 0, 0),
    };
    m.onBeforeCompile = hook;
    m.customProgramCacheKey = () => 'carmodels';
    live.add(m);
    return m;
  }
  const material = makeMaterial();          // used as it is by instanced traffic: tail lamps gently lit
  const setEnvIntensity = v => { envIntensity = v; for (const m of live) m.envMapIntensity = v; };

  // ---------------------------------------------------------------- curves and the triangle collector
  // Smooth curve through points without overshoot (monotone cubic).
  function curve(p) {
    if (typeof p === 'number') return () => p;
    const n = p.length, d = [], m = [];
    for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
    m.push(d[0]);
    for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]));
    m.push(d[n - 2]);
    return x => {
      if (x <= p[0][0]) return p[0][1];
      if (x >= p[n - 1][0]) return p[n - 1][1];
      let i = 0; while (x > p[i + 1][0]) i++;
      const h = p[i + 1][0] - p[i][0], t = (x - p[i][0]) / h, t2 = t * t, t3 = t2 * t;
      return p[i][1] * (2 * t3 - 3 * t2 + 1) + m[i] * h * (t3 - 2 * t2 + t) + p[i + 1][1] * (3 * t2 - 2 * t3) + m[i + 1] * h * (t3 - t2);
    };
  }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const fill = (list, step) => {            // sorted, without repeats, with extra lines so no gap is wider than step
    const s = [...list].sort((a, b) => a - b), out = [s[0]];
    for (let i = 1; i < s.length; i++) {
      const gap = s[i] - s[i - 1];
      if (gap < 1e-5) continue;
      const n = Math.max(1, Math.ceil(gap / step - 0.15));
      for (let k = 1; k <= n; k++) out.push(s[i - 1] + gap * k / n);
    }
    return out;
  };

  // The panels as they are actually built: flat between grid lines, where the formula behind them is curved.
  function panels(fn, us, ws, sign) {
    const pts = us.map(u => ws.map(w => fn(u, w))), find = (l, v) => { let i = 0; while (i < l.length - 2 && v > l[i + 1]) i++; return [i, (v - l[i]) / (l[i + 1] - l[i])]; };
    const at = (u, w) => {
      const [i, t] = find(us, u), [j, k] = find(ws, w), a = pts[i][j], b = pts[i + 1][j], c = pts[i + 1][j + 1], d = pts[i][j + 1];
      return [0, 1, 2].map(q => lerp(lerp(a[q], b[q], t), lerp(d[q], c[q], t), k));
    };
    return { at, us, ws, sign };
  }

  function Builder() {
    const pos = [], mat = [], part = [], pane = [], wear = [];
    const B = {
      pos, mat, part, pane, wear, hidden: [], flush: 0.0065, glassOf: 0, swap: null, inner: false, on: 0,
      wearing(v, fn) { B.on = WEAR[v]; fn(); B.on = 0; },   // everything fn builds belongs to that option only
      tri(a, b, c, m, p = 'body') {
        const n = cross(sub(b, a), sub(c, a));
        if (dot(n, n) < 1e-13) return;      // collapsed by a wheel arch or a lathe pole
        pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        if (B.swap && m === 'paint') m = B.swap;
        mat.push(MID[m]); B.hidden.push(B.inner); wear.push(B.on); part.push(PARTS.indexOf(p)); pane.push(m === 'glass' ? B.glassOf : 0);
      },
      quad(a, b, c, d, m, p) {
        const ac = sub(c, a), bd = sub(d, b);
        if (dot(ac, ac) <= dot(bd, bd)) { B.tri(a, b, c, m, p); B.tri(a, c, d, m, p); } else { B.tri(a, b, d, m, p); B.tri(b, c, d, m, p); }
      },
      // Quad wound so that it faces dir.
      face(a, b, c, d, dir, m, p) { if (dot(cross(sub(c, a), sub(d, b)), dir) >= 0) B.quad(a, b, c, d, m, p); else B.quad(d, c, b, a, m, p); },
      // S(u, w) -> point. sign: +1 when du x dw points outward. cell(u, w) -> [material, part, pane] or null for nothing.
      grid(S, us, ws, sign, cell) {
        const pts = us.map(u => ws.map(w => S(u, w)));
        for (let i = 0; i < us.length - 1; i++) for (let j = 0; j < ws.length - 1; j++) {
          const c = cell((us[i] + us[i + 1]) / 2, (ws[j] + ws[j + 1]) / 2, i, j);
          if (!c) continue;
          B.glassOf = PANE[c[2]] || 0;
          if (sign > 0) B.quad(pts[i][j], pts[i + 1][j], pts[i + 1][j + 1], pts[i][j + 1], c[0], c[1]);
          else B.quad(pts[i][j], pts[i][j + 1], pts[i + 1][j + 1], pts[i + 1][j], c[0], c[1]);
        }
        B.glassOf = 0;
      },
      // A strip of trim standing `off` proud of a surface, with edges. pts: [u, w0, w1] along the strip. edge: material of the edges.
      // It is cut at the surface's own grid lines, so it lies exactly on the panels and follows every recess.
      strip(S, pts, off, m, p = 'body', { edge = m } = {}) {
        const line = [pts[0]];
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i], lo = Math.min(a[0], b[0]), hi = Math.max(a[0], b[0]);
          const cuts = S.us.filter(u => u > lo + 0.004 && u < hi - 0.004); if (b[0] < a[0]) cuts.reverse();
          for (const u of cuts) { const t = (u - a[0]) / (b[0] - a[0]); line.push([u, lerp(a[1], b[1], t), lerp(a[2], b[2], t)]); }
          line.push(b);
        }
        const low = Math.min(...line.map(l => l[1])), high = Math.max(...line.map(l => l[2])), mid = S.ws.filter(w => w > low + 0.004 && w < high - 0.004);
        const e = 1e-3, sg = S.sign, deep = Math.min(-0.006, off - 0.03);
        const lift = (u, w) => {
          const q = S.at(u, w), n = unit(cross(sub(S.at(u + e, w), S.at(u - e, w)), sub(S.at(u, w + e), S.at(u, w - e))));
          return [add(q, n, sg * off), add(q, n, deep * sg)];
        };
        const L = line.map(([u, a, b]) => [a, ...mid.map(w => clamp(w, a, b)), b].map(w => lift(u, w)));
        const q = (a, b, c, d, mm) => (sg > 0 ? B.quad(a, b, c, d, mm, p) : B.quad(d, c, b, a, mm, p)), k = mid.length + 1;
        for (let i = 0; i < L.length - 1; i++) {
          const A = L[i], C = L[i + 1];
          for (let j = 0; j < k; j++) q(A[j][0], C[j][0], C[j + 1][0], A[j + 1][0], m);
          if (off < B.flush && off > 0) continue;   // flush trim needs no edges
          q(A[0][1], C[0][1], C[0][0], A[0][0], edge);
          q(A[k][0], C[k][0], C[k][1], A[k][1], edge);
        }
        const cap = (c, flip) => {
          if (Math.abs(c[0][0][0]) < 1e-3 && Math.abs(c[k][0][0]) < 1e-3) return;   // on the centre line: the mirrored half carries on
          for (let j = 0; j < k; j++) if (flip) q(c[j][0], c[j][1], c[j + 1][1], c[j + 1][0], edge); else q(c[j][1], c[j][0], c[j + 1][0], c[j + 1][1], edge);
        };
        if (off > B.flush || off < 0) { cap(L[0], false); cap(L[L.length - 1], true); }
      },
      // Box with chamfered edges. x from 0 means "carries on across the centre line". n: subdivisions, so big panels can crumple.
      // f: bends a point after the box is made. skip: string of faces to leave out, such as '-y'.
      box(x0, x1, y0, y1, z0, z1, m, p = 'body', { c = 0.008, n = [1, 1, 1], f = q => q, skip = '' } = {}) {
        if (c <= 0.008) c = 0;              // too small to see from a chase camera, and a chamfer costs 32 triangles
        const lo = [x0, y0, z0], hi = [x1, y1, z1], open = x0 === 0;
        const ci = [0, 1, 2].map(i => Math.min(c, (hi[i] - lo[i]) * 0.45));
        const line = i => Array.from({ length: n[i] + 1 }, (_, k) => {
          const a = lo[i] + (i === 0 && open ? 0 : ci[i]), b = hi[i] - ci[i];
          return a + (b - a) * k / n[i];
        });
        const ln = [line(0), line(1), line(2)], ax = 'xyz';
        const put = (pts, dir) => {
          const flip = dot(cross(sub(pts[2], pts[0]), sub(pts[3] || pts[1], pts[1])), dir) < 0;
          const q = pts.map(f); if (flip) q.reverse();
          if (q.length === 4) B.quad(q[0], q[1], q[2], q[3], m, p); else B.tri(q[0], q[1], q[2], m, p);
        };
        const pt = (i, a, j, b, k, d) => { const q = []; q[i] = a; q[j] = b; q[k] = d; return q; };
        for (let i = 0; i < 3; i++) for (const s of [-1, 1]) {
          if (i === 0 && s < 0 && open) continue;
          if (skip.includes((s < 0 ? '-' : '+') + ax[i])) continue;
          const j = (i + 1) % 3, k = (i + 2) % 3, v = s < 0 ? lo[i] : hi[i], dir = [0, 0, 0]; dir[i] = s;
          for (let a = 0; a < n[j]; a++) for (let b = 0; b < n[k]; b++)
            put([pt(i, v, j, ln[j][a], k, ln[k][b]), pt(i, v, j, ln[j][a + 1], k, ln[k][b]), pt(i, v, j, ln[j][a + 1], k, ln[k][b + 1]), pt(i, v, j, ln[j][a], k, ln[k][b + 1])], dir);
        }
        if (c <= 0) return;
        const end = (i, s) => (s < 0 ? ln[i][0] : ln[i][n[i]]), out = (i, s) => (s < 0 ? lo[i] : hi[i]);
        for (const [i, j, k] of [[0, 1, 2], [0, 2, 1], [1, 2, 0]]) for (const s of [-1, 1]) for (const t of [-1, 1]) {
          if (open && ((i === 0 && s < 0) || (j === 0 && t < 0))) continue;
          const dir = [0, 0, 0]; dir[i] = s; dir[j] = t;
          for (let a = 0; a < n[k]; a++) put([pt(i, out(i, s), j, end(j, t), k, ln[k][a]), pt(i, out(i, s), j, end(j, t), k, ln[k][a + 1]), pt(i, end(i, s), j, out(j, t), k, ln[k][a + 1]), pt(i, end(i, s), j, out(j, t), k, ln[k][a])], dir);
        }
        for (const a of [-1, 1]) for (const b of [-1, 1]) for (const d of [-1, 1]) {
          if (open && a < 0) continue;
          const tri = [[out(0, a), end(1, b), end(2, d)], [end(0, a), out(1, b), end(2, d)], [end(0, a), end(1, b), out(2, d)]];
          if (dot(cross(sub(tri[1], tri[0]), sub(tri[2], tri[0])), [a, b, d]) < 0) tri.reverse();
          const q = tri.map(f); B.tri(q[0], q[1], q[2], m, p);
        }
      },
      // Turned shape: prof is [along the axis, radius, material of the band that starts here], drawn so its left side is outside.
      lathe(prof, o, axis, seg, p = 'body', turn = 0) {
        const at = (t, r, a) => {
          const c = Math.cos(a) * r, s = Math.sin(a) * r;
          return axis === 'x' ? [o[0] + t, o[1] + c, o[2] + s] : axis === 'y' ? [o[0] + s, o[1] + t, o[2] + c] : [o[0] + c, o[1] + s, o[2] + t];
        };
        for (let i = 0; i < prof.length - 1; i++) for (let k = 0; k < seg; k++) {
          const a = turn + k / seg * TAU, b = turn + (k + 1) / seg * TAU, [t0, r0, m] = prof[i], [t1, r1] = prof[i + 1];
          B.quad(at(t0, r0, a), at(t0, r0, b), at(t1, r1, b), at(t1, r1, a), m, p);
        }
      },
      // Skin over a row of cross-sections (closed outlines, all with the same number of points), with both ends capped unless they meet the centre line.
      sweep(rings, m, p = 'body', ends = true) {
        const mean = r => r.reduce((a, q) => add(a, q, 1 / r.length), [0, 0, 0]), C = rings.map(mean), n = rings[0].length;
        for (let i = 0; i < rings.length - 1; i++) for (let j = 0; j < n; j++) {
          const a = rings[i][j], b = rings[i][(j + 1) % n], c = rings[i + 1][(j + 1) % n], d = rings[i + 1][j], mid = mean([a, b, c, d]);
          B.face(a, b, c, d, sub(mid, mean([C[i], C[i + 1]])), typeof m === 'function' ? m(j) : m, p);
        }
        if (ends) for (const [i, k] of [[0, 1], [rings.length - 1, rings.length - 2]]) {
          const r = rings[i], dir = sub(C[i], C[k]); if (r.every(q => Math.abs(q[0]) < 1e-3)) continue;
          for (let j = 1; j < n - 1; j++) B.face(r[0], r[j], r[j + 1], r[j + 1], dir, typeof m === 'function' ? m(0) : m, p);
        }
      },
      mirror() {
        const n = mat.length, flip = PARTS.map(q => (q.endsWith('L') ? PARTS.indexOf(q.slice(0, -1) + 'R') : PARTS.indexOf(q)));
        for (let i = 0; i < n; i++) {
          const o = i * 9;
          for (const k of [0, 6, 3]) pos.push(-pos[o + k], pos[o + k + 1], pos[o + k + 2]);
          mat.push(mat[i]); B.hidden.push(B.hidden[i]); wear.push(wear[i]); part.push(flip[part[i]]); pane.push(pane[i] === PANE.left ? PANE.right : pane[i]);
        }
      },
    };
    return B;
  }

  // Normals from faces, shared within a smoothing group only, so creases stay hard. Used at build and again after each dent.
  // `only` marks the groups to redo; leave it out for all of them.
  function computeNormals(d, pos, idx, nrm, only, count = idx.length) {
    const acc = d.acc, slot = d.slot;
    acc.fill(0);
    for (let i = 0; i < count; i += 3) {
      const a = idx[i], b = idx[i + 1], c = idx[i + 2];
      const sa = slot[a], sb = slot[b], sc = slot[c];
      if (only && !(only[sa] | only[sb] | only[sc])) continue;
      const a3 = a * 3, b3 = b * 3, c3 = c * 3;
      const ux = pos[b3] - pos[a3], uy = pos[b3 + 1] - pos[a3 + 1], uz = pos[b3 + 2] - pos[a3 + 2];
      const vx = pos[c3] - pos[a3], vy = pos[c3 + 1] - pos[a3 + 1], vz = pos[c3 + 2] - pos[a3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      acc[sa * 3] += nx; acc[sa * 3 + 1] += ny; acc[sa * 3 + 2] += nz;
      acc[sb * 3] += nx; acc[sb * 3 + 1] += ny; acc[sb * 3 + 2] += nz;
      acc[sc * 3] += nx; acc[sc * 3 + 1] += ny; acc[sc * 3 + 2] += nz;
    }
    for (let v = 0; v < slot.length; v++) {
      const s = slot[v];
      if (only && !only[s]) continue;
      const x = acc[s * 3], y = acc[s * 3 + 1], z = acc[s * 3 + 2], l = Math.sqrt(x * x + y * y + z * z);
      if (l < 1e-12) continue;
      nrm[v * 3] = x / l; nrm[v * 3 + 1] = y / l; nrm[v * 3 + 2] = z / l;
    }
  }

  // Turns collected triangles into indexed arrays, sorted into runs: one per part, look option and whether it is hidden inside.
  function finish(B, sillY, outerOnly) {
    if (outerOnly) {
      const keep = B.mat.map((_, i) => i).filter(i => !B.hidden[i]), pick = a => keep.map(i => a[i]);
      B = { pos: keep.flatMap(i => B.pos.slice(i * 9, i * 9 + 9)), mat: pick(B.mat), part: pick(B.part), pane: pick(B.pane), wear: pick(B.wear), hidden: pick(B.hidden) };
    }
    const n = B.mat.length, P = B.pos, key = new Map(), at = [], pid = new Int32Array(n * 3), fn = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) {
      for (let k = 0; k < 3; k++) {
        const o = t * 9 + k * 3, s = Math.round(P[o] * 5e3) + ',' + Math.round(P[o + 1] * 5e3) + ',' + Math.round(P[o + 2] * 5e3);
        let id = key.get(s); if (id === undefined) { id = at.length; key.set(s, id); at.push([]); }
        pid[t * 3 + k] = id; at[id].push(t * 3 + k);
      }
      const o = t * 9, u = unit(cross([P[o + 3] - P[o], P[o + 4] - P[o + 1], P[o + 5] - P[o + 2]], [P[o + 6] - P[o], P[o + 7] - P[o + 1], P[o + 8] - P[o + 2]]));
      fn.set(u, t * 3);
    }
    const group = new Int32Array(n * 3).fill(-1); let slots = 0;
    for (const cs of at) for (const c of cs) {
      if (group[c] >= 0) continue;
      const stack = [c]; group[c] = slots;
      while (stack.length) {
        const a = (stack.pop() / 3 | 0) * 3;
        for (const e of cs) {
          if (group[e] >= 0) continue;
          const b = (e / 3 | 0) * 3;
          if (fn[a] * fn[b] + fn[a + 1] * fn[b + 1] + fn[a + 2] * fn[b + 2] > CREASE) { group[e] = slots; stack.push(e); }
        }
      }
      slots++;
    }
    const rank = i => B.part[i] * 32 + B.wear[i] * 2 + +B.hidden[i];
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => rank(a) - rank(b) || a - b);
    const pos = [], col = [], amat = [], slot = [], pane = [], idx = new (n * 3 > 65535 ? Uint32Array : Uint16Array)(n * 3), seen = new Map(), runs = [];
    let w = 0, r = null;
    for (const t of order) {
      if (!r || r.rank !== rank(t)) runs.push(r = { rank: rank(t), part: PARTS[B.part[t]], wear: B.wear[t], inner: B.hidden[t], start: w, count: 0, box: new THREE.Box3() });
      for (let k = 0; k < 3; k++) {
        const c = t * 3 + k, m = B.mat[t], id = group[c] * 8192 + m * 8 + B.pane[t];
        let v = seen.get(id);
        const o = t * 9 + k * 3;
        if (v === undefined) {
          v = slot.length; seen.set(id, v);
          pos.push(P[o], P[o + 1], P[o + 2]); slot.push(group[c]); pane.push(B.pane[t]);
          const D = MDATA[m];
          // Road film and shade gather low on the body.
          const ao = D.a[3] > 0.9 ? 0.8 + 0.2 * smooth(sillY, sillY + 0.38, P[o + 1]) : 1;
          col.push(...D.c.map(q => q * 255 * ao), 255); amat.push(...D.a.map(q => q * 255));
        }
        idx[w++] = v; r.box.expandByPoint(new V3(P[o], P[o + 1], P[o + 2]));
      }
      r.count += 3;
    }
    const d = {
      pos: new Float32Array(pos), nrm: new Float32Array(pos.length), col: new Uint8Array(col.map(Math.round)), amat: new Uint8Array(amat.map(Math.round)),
      idx, slot: new Int32Array(slot), slots, pane: new Uint8Array(pane), runs, acc: new Float32Array(slots * 3), tris: n,
    };
    computeNormals(d, d.pos, idx, d.nrm);
    return d;
  }
  function toGeometry(d) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(d.nrm, 3));
    g.setAttribute('color', new THREE.BufferAttribute(d.col, 4, true));
    g.setAttribute('aMat', new THREE.BufferAttribute(d.amat, 4, true));
    g.setAttribute('aRest', d.rest ? new THREE.BufferAttribute(d.rest, 3) : g.attributes.position);   // undamaged: the same numbers, so the same buffer
    g.setIndex(new THREE.BufferAttribute(d.idx, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }

  // ---------------------------------------------------------------- the two bent boxes
  function loft(B, d) {
    const bot = curve(d.bot), top = curve(d.top), W = curve(d.W), inset = curve(d.sec), crown = curve(d.crown || 0);
    const inF = curve(d.nose), inR = curve(d.tail), [zr, zf] = d.ends;
    const plan = (a, S, n) => S * (1 - Math.pow(Math.max(0, 1 - Math.pow(Math.min(1, Math.abs(a)), n)), 1 / n));
    const arches = d.wheels.filter(w => w.arch).map(w => ({ z: w.z, y: w.r + (w.up || 0), R: w.arch, r: w.r }));
    const fa = arches.reduce((m, w) => Math.max(m, w.z + w.R), -9), ra = arches.reduce((m, w) => Math.min(m, w.z - w.R), 9);
    const sf = Math.max(fa + 0.02, zf - 0.9), sr = Math.min(ra - 0.02, zr + 0.9);
    // Eases the setback off as it nears the length available, so a rounded corner can never fold back over the wheel arch.
    const ease2 = (d, room) => room * (1 - Math.exp(-d / room)), roomF = 0.8 * (zf - sf), roomR = 0.8 * (sr - zr);
    const X = (v, s, y) => {
      let f = 0;
      for (const w of arches) if (d.flare) f = Math.max(f, d.flare * (1 - smooth(w.R, w.R + (d.flareW || 0.26), Math.hypot(s - w.z, y - w.y))));
      return W(s) - inset(v) + f;
    };
    // a: 0 centre to 1 side. v: 0 sill to 1 shoulder. s: along the car.
    const P = (a, v, s) => {
      const b = bot(s), t = top(s), y0 = b + (t - b) * v, x = a * X(v, s, y0);
      const y = y0 + (crown(s) * (1 - Math.pow(Math.min(1, Math.abs(a)), 2.4)) + (d.relief ? d.relief(Math.abs(a), s) : 0)) * v * v * v * v;
      const kf = clamp((s - sf) / (zf - sf), 0, 1), kr = clamp((sr - s) / (sr - zr), 0, 1);
      const z = s - kf * ease2(plan(a, d.planF[0], d.planF[1]) + inF(v), roomF) + kr * ease2(plan(a, d.planR[0], d.planR[1]) + inR(v), roomR);
      return [x, y, z];
    };
    const archV = s => {
      for (const w of arches) {
        const u = s - w.z;
        if (Math.abs(u) <= w.R + 1e-6) { const b = bot(s); return (w.y + Math.sqrt(Math.max(0, w.R * w.R - u * u)) - b) / (top(s) - b); }
      }
      return 0;
    };
    const wi = d.wheels.length ? Math.min(...d.wheels.map(w => w.x - w.w / 2)) - 0.05 : 0.5;
    // Shoulder height under a point, for standing the glasshouse on.
    const deckY = (x, z) => { let s = z; for (let i = 0; i < 3; i++) s += z - P(clamp(x / X(1, s, 1), 0, 1), 1, clamp(s, zr, zf))[2]; s = clamp(s, zr, zf); return P(clamp(x / X(1, s, 1), 0, 1), 1, s)[1]; };
    const L = { P, X, bot, top, W, deckY, archV, zr, zf, wi, fa, ra }, K = d.cab.open ? openShape(L, d.cab) : cabinShape(L, d.cab);
    // Lines across the car
    const st = [zr, zf, ...(d.at || [])], na = d.archN || 10;
    for (const w of arches) for (let i = 0; i <= na; i++) st.push(w.z + w.R * Math.cos(Math.PI * i / na));
    for (const w of arches) st.push(w.z - w.R - 0.003, w.z + w.R + 0.003);
    const pair = z => st.push(z - GAP, z + GAP);
    if (d.cab.open) st.push(...d.cab.open);
    if (d.door) d.door.forEach(pair);
    if (d.hood) d.hood.slice(0, 2).forEach(pair);
    if (d.boot) d.boot.slice(0, 2).forEach(pair);
    const ss = fill(st, d.step || 0.17);
    // Lines up the side
    const gv = GAP / 0.62, rows = [0, 1, ...d.rows];
    if (d.sillV) rows.push(d.sillV - gv, d.sillV + gv);
    if (d.split) rows.push(d.split - gv, d.split + gv);
    const vs = fill(rows, 1);
    // Lines out from the centre
    const ca = [0, 1, ...(d.cols || [0.25, 0.5, 0.7, 0.93, 0.98]), ...(d.cab.open ? [d.cab.wide] : [])];
    const ga = GAP / (d.W[0][1] || 1);
    for (const h of [d.hood, d.boot]) if (h) ca.push(h[2] - ga, h[2] + ga);
    const as = fill(ca, 1);

    const near = (v, x, g) => Math.abs(v - x) < g;
    const sideCell = (s, v) => {
      const front = s > fa + 0.004, rear = s < ra - 0.004;
      if (d.sideMat) { const m = d.sideMat(s, v); if (m) return m; }
      if (d.door && s > d.door[0] - GAP && s < d.door[1] + GAP && v > d.sillV - gv) {
        if (near(s, d.door[0], GAP) || near(s, d.door[1], GAP) || near(v, d.sillV, gv)) return ['gap'];
        if (!(archV(s) > 0)) return ['paint', 'doorL'];
      }
      if (d.split && ((front && d.frontBumper) || (rear && d.rearBumper))) {
        if (near(v, d.split, gv)) return ['gap'];
        if (v < d.split) return [v < d.sillV && d.sillMat ? d.sillMat : d.bumperMat || 'paint', front ? 'frontBumper' : 'rearBumper'];
      }
      return [d.sillMat && v < d.sillV ? d.sillMat : 'paint'];
    };
    const S = { side: panels((q, v) => P(1, v, q), ss, vs, -1), top: panels((a, q) => P(a, 1, q), as, ss, -1), front: panels((a, v) => P(a, v, zf), as, vs, 1), rear: panels((a, v) => P(a, v, zr), as, vs, -1) };
    // Rows are pushed up onto the wheel arch, so the arch edge is exact and lines along the side stay straight.
    {
      const pts = ss.map(s => { const lo = archV(s); return vs.map(v => P(1, Math.max(v, lo), s)); });
      for (let i = 0; i < ss.length - 1; i++) for (let j = 0; j < vs.length - 1; j++) {
        const c = sideCell((ss[i] + ss[i + 1]) / 2, (vs[j] + vs[j + 1]) / 2);
        B.quad(pts[i][j], pts[i][j + 1], pts[i + 1][j + 1], pts[i + 1][j], c[0], c[1]);
      }
    }
    const topCell = (a, s) => {
      if (d.cab.open ? a < d.cab.wide && s > d.cab.open[0] && s < d.cab.open[1] : K.inside(P(a, 1, s))) return null;
      for (const [h, name] of [[d.hood, 'hood'], [d.boot, 'boot']]) if (h && s > h[0] - GAP && s < h[1] + GAP && a < h[2] + ga) {
        if (near(s, h[0], GAP) || near(s, h[1], GAP) || near(a, h[2], ga)) return ['gap'];
        return [d.topMat ? d.topMat(a, s) || 'paint' : 'paint', name];
      }
      return [d.topMat ? d.topMat(a, s) || 'paint' : 'paint'];
    };
    B.grid(S.top.at, as, ss, -1, topCell);
    const endCell = front => (a, v) => {
      const name = front ? 'frontBumper' : 'rearBumper';
      if (d.split && d[name]) {
        if (near(v, d.split, gv)) return ['gap'];
        if (v < d.split) return [v < d.sillV && d.sillMat ? d.sillMat : d.bumperMat || 'paint', name];
      }
      return ['paint'];
    };
    B.grid(S.front.at, as, vs, 1, endCell(true));
    B.grid(S.rear.at, as, vs, -1, endCell(false));

    // Wheel wells and floor
    for (const w of arches) {
      const e = []; const y0 = bot(w.z);
      e.push([P(1, 0, w.z - w.R), -1]);
      for (let i = na; i >= 0; i--) { const s = w.z + w.R * Math.cos(Math.PI * i / na); e.push([P(1, archV(s), s), i]); }
      e.push([P(1, 0, w.z + w.R), -1]);
      const lw = d.lip ? d.lip[0] : 0.022, lo = d.lip ? d.lip[1] : 0.008, lm = d.lip ? d.lip[2] : 'paint';
      const ring = e.map(([q, i], k) => {
        const g = i < 0 ? [0, k ? 1 : -1] : [Math.sin(Math.PI * i / na), Math.cos(Math.PI * i / na)];
        const s2 = w.z + g[1] * (w.R + lw), yy = i < 0 ? bot(s2) : w.y + g[0] * (w.R + lw), b = bot(s2), v = clamp((yy - b) / (top(s2) - b), 0, 1);
        const o = P(1, v, s2);
        return { o: add(o, [0.002, 0, 0]), r: [o[0] + lo, o[1] - g[0] * 0.004, o[2] - g[1] * 0.004], q: [q[0] + lo, q[1], q[2]], i: [q[0] - 0.03, q[1], q[2]], in: [wi, q[1], q[2]], g };
      });
      for (let k = 0; k < ring.length - 1; k++) {
        const a = ring[k], b = ring[k + 1], gm = [0, a.g[0] + b.g[0], a.g[1] + b.g[1]];
        const low = d.split && Math.max(a.q[1], b.q[1]) < y0 + (top(w.z) - y0) * d.split + 0.02;   // this bit of lip goes with the bumper
        const lp = low && d.frontBumper && w.z + w.R > fa - 0.01 && gm[2] > 0 ? 'frontBumper' : low && d.rearBumper && w.z - w.R < ra + 0.01 && gm[2] < 0 ? 'rearBumper' : 'body';
        B.face(a.o, b.o, b.r, a.r, [0.2, gm[1], gm[2]], lm, lp);
        B.face(a.r, b.r, b.q, a.q, [1, 0, 0], lm, lp);
        B.face(a.q, b.q, b.i, a.i, [0, -gm[1], -gm[2]], lm, lp);
        B.face(a.i, b.i, b.in, a.in, [0, -gm[1], -gm[2]], 'under');
        const c = [wi, y0, w.z];
        B.face(a.in, b.in, c, c, [1, 0, 0], 'under');
      }
    }
    const fs = fill([zr, zf, ...arches.flatMap(w => [w.z - w.R - 0.003, w.z - w.R, w.z + w.R, w.z + w.R + 0.003])], 0.6);
    for (let i = 0; i < fs.length - 1; i++) {
      const s0 = fs[i], s1 = fs[i + 1], m = (s0 + s1) / 2, inArch = arches.some(w => Math.abs(m - w.z) < w.R);
      for (const [a0, a1] of [[0, 0.5], [0.5, 1], ...(inArch ? [] : [[-1, -1]])]) {
        const q = (a, s) => { const e = P(1, 0, s); return a < 0 ? e : [wi * a, e[1], P(wi * a / e[0], 0, s)[2]]; };
        const pts = a0 < 0 ? [q(1, s0), q(-1, s0), q(-1, s1), q(1, s1)] : [q(a0, s0), q(a1, s0), q(a1, s1), q(a0, s1)];
        B.face(pts[0], pts[1], pts[2], pts[3], [0, -1, 0], 'pan');
      }
    }
    L.S = S;
    return { L, K };
  }

  // The glasshouse. q: 0 rear to 1 front. v: 0 belt line to 1 roof edge.
  function cabinShape(L, c) {
    const fx = curve([[0, 0], [0.5, 0.44], [0.84, 0.77], [0.94, 0.89], [1, 1]]), fy = curve([[0, 0], [0.5, 0.53], [0.84, 0.885], [0.94, 0.968], [1, 1]]);
    const fz = curve([[0, 0], [0.5, 0.485], [0.84, 0.83], [0.94, 0.94], [1, 1]]);
    const xb = curve(c.xb), xr = curve(c.xr), roof = curve(c.roof);
    const at = (a, v, q) => {
      const A = Math.abs(a), zF = lerp(c.cowl, c.head, fz(v)) - c.sf * Math.pow(A, 2.2) * lerp(1, 0.7, v), zR = lerp(c.base, c.tail, fz(v)) + c.sr * Math.pow(A, 2.6);
      const zb0 = lerp(c.base + c.sr * Math.pow(A, 2.6), c.cowl - c.sf * Math.pow(A, 2.2), q);
      const bx = xb(q), x = a * (lerp(bx, xr(q), fx(v)) + (c.bulge || 0) * Math.sin(Math.PI * v));
      const yb = L.deckY(A * bx, zb0) - 0.02, yt = roof(q) + (c.crown || 0.03) * (1 - Math.pow(A, 2.4));
      const bow = (c.bowR || 0) * Math.pow(1 - q, 3) * 4 * v * (1 - v) + (c.bowF || 0) * Math.pow(q, 3) * 4 * v * (1 - v);
      return [x, lerp(yb, yt, fy(v)) + bow, lerp(zR, zF, q)];
    };
    const inside = p => {                   // hides body triangles that sit under the cabin
      const q = (p[2] - c.base) / (c.cowl - c.base), A = Math.min(1, p[0] / xb(clamp(q, 0, 1)));
      return p[0] < xb(clamp(q, 0, 1)) - 0.05 && p[2] > c.base + c.sr * Math.pow(A, 2.6) + 0.06 && p[2] < c.cowl - c.sf * Math.pow(A, 2.2) - 0.06;
    };
    return { at, inside };
  }
  function cabin(B, K, c) {
    const g0 = c.g0 || 0.07, g1 = c.g1 || 0.86, skin = c.skin || 'paint', pil = c.pillar || skin, ag = c.ag || 0.87;
    const qs = fill([0, 1, ...(c.qs || []), ...c.win.flatMap(w => [w[0], w[1]])], c.qstep || 0.16);
    const vs = fill(c.qstep ? [0, g0, g1, 1] : [0, g0, 0.5, g1, 0.94, 1], 1), as = fill(c.qstep ? [0, 0.5, ag, 1] : [0, 0.35, 0.66, ag, 1], 1);
    const S = K.S = { side: panels((q, v) => K.at(1, v, q), qs, vs, -1), roof: panels((a, q) => K.at(a, 1, q), as, qs, -1), front: panels((a, v) => K.at(a, v, 1), as, vs, 1), rear: panels((a, v) => K.at(a, v, 0), as, vs, -1) };
    B.grid(S.side.at, qs, vs, -1, (q, v) => {
      if (v < g0) return ['trim'];
      if (v < g1) {
        for (const w of c.win) if (q > w[0] && q < w[1]) return ['glass', w[2] || 'body', 'left'];
        const first = c.win[0][0], last = c.win[c.win.length - 1][1];
        return [q > first && q < last ? 'gloss' : q > last ? c.aPillar || pil : pil];
      }
      return [c.roofMat || skin];
    });
    B.grid(S.roof.at, as, qs, -1, (a, q) => (c.sunroof && a < 0.66 && q > 0.3 && q < 0.8 ? ['gloss'] : [c.roofMat || skin]));
    B.grid(S.front.at, as, vs, 1, (a, v) => (v < g0 ? ['trim'] : v < g1 + 0.09 && a < ag ? ['glass', 'body', 'front'] : v < g1 ? [c.aPillar || pil] : [c.roofMat || skin]));
    const rp = c.rearPart || 'body';
    B.grid(S.rear.at, as, vs, -1, (a, v) => (!c.noBack && v > g0 && v < (c.rg1 || g1 + 0.01) && a < ag ? ['glass', rp, 'rear'] : v < g0 ? ['trim', rp] : v < g1 ? [pil, rp] : [c.roofMat || skin]));
  }

  // Dark hollow behind a panel, so nothing is see-through when the panel is gone.
  function hollow(B, S, us, ws, dir, depth, m = 'under') {
    const line = ([a, b]) => { const e = Math.min(0.03, Math.abs(b - a) * 0.08), o = a === 0 ? [0] : [a, a + e]; return [...o, b - e, b]; };
    const U = line(us), W = line(ws), rim = (v, r) => (v === r[0] && v !== 0) || v === r[1];
    B.inner = true;
    B.grid((u, w) => add(S.at(u, w), dir, rim(u, us) || rim(w, ws) ? 0.001 : depth), U, W, S.sign, () => [m]);
    B.inner = false;
  }

  // ---------------------------------------------------------------- wheels
  // Outer face toward +x. style: how the spokes are drawn.
  function wheelSoup(w, hi) {
    const B = Builder(), R = w.r, h = w.w / 2, seg = hi ? 22 : 12, m = 'rim', ri = R * (w.wall || 0.7);
    const tyre = hi
      ? [[-h, R * 0.8, 'rubber'], [-h + 0.022, R * 0.985, 'rubber'], [h * 0.6, R, 'rubber'], [h - 0.022, R * 0.975, 'rubber'], [h, R * 0.86, 'rubber'], [h - 0.012, ri, 'rubber']]
      : [[-h, R * 0.95, 'rubber'], [h - 0.03, R, 'rubber'], [h, R * 0.9, 'rubber'], [h - 0.01, ri, 'rubber']];
    B.lathe(tyre, [0, 0, 0], 'x', seg);
    if (!hi) {
      // Plain wheel: a dished disc with a hub, dark ring of holes suggested by one dark band.
      B.lathe([[h - 0.01, ri, m], [h - 0.03, ri * 0.86, 'under'], [h - 0.05, ri * 0.72, m], [h - 0.02, ri * 0.34, m], [h - 0.02, 0, m]], [0, 0, 0], 'x', seg);
      return B;
    }
    if (w.style === 'cover') {
      // Moon disc: one shallow spun plate, a rolled edge, a ring of small slots and a centre nut.
      B.lathe([[h - 0.012, ri, m], [h + 0.004, ri * 0.97, m], [h - 0.004, ri * 0.9, m], [h + 0.012, ri * 0.55, m], [h + 0.018, ri * 0.16, 'dark'], [h + 0.03, ri * 0.13, 'dark'], [h + 0.03, 0, 'dark']], [0, 0, 0], 'x', seg);
      for (let i = 0; i < 12; i++) {
        const a = i / 12 * TAU, pt = (r, t) => [h + 0.006 + (0.9 - r) * 0.02, ri * r * Math.cos(a + t), ri * r * Math.sin(a + t)];
        B.face(pt(0.7, -0.07), pt(0.7, 0.07), pt(0.84, 0.05), pt(0.84, -0.05), [1, 0, 0], 'gap');
      }
      return B;
    }
    const dish = w.style === 'dish';
    if (dish) B.lathe([[h - 0.004, ri, m], [h + 0.004, ri * 0.97, m], [h - 0.075, ri * 0.8, m], [h - 0.085, ri * 0.74, 'dark'], [h - 0.15, ri * 0.7, m + 'Smear'], [h - 0.15, 0, 'gap']], [0, 0, 0], 'x', seg);
    else B.lathe([[h - 0.012, ri, m], [h - 0.004, ri * 0.965, m], [h - 0.03, ri * 0.92, 'dark'], [h - 0.16, ri * 0.88, m + 'Smear'], [h - 0.16, 0, 'gap']], [0, 0, 0], 'x', seg);
    const hub = dish ? h - 0.07 : h - 0.022;
    B.lathe([[0.012, ri * 0.74, 'disc'], [0.012, ri * 0.3, 'dark'], [hub - 0.008, ri * 0.2, m], [hub, ri * 0.14, m], [hub, 0, m]], [0, 0, 0], 'x', 12);
    const sm = m + 'Spoke', spoke = (ang, w0, w1, sweep, x0, x1, r0 = 0.13, r1 = 0.945) => {
      const pt = (r, t, x) => { const c = Math.cos(ang), s = Math.sin(ang); return [x, r * c - t * s, r * s + t * c]; };
      const n = sweep > 0.05 ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const f = k => { const u = (i + k) / n, r = ri * lerp(r0, r1, u), hw = lerp(w0, w1, u) / 2, t = sweep * u * u, x = lerp(x0, x1, u) - 0.016 * Math.sin(Math.PI * u); return [pt(r, t - hw, x), pt(r, t - hw * 0.62, x + 0.012), pt(r, t + hw * 0.62, x + 0.012), pt(r, t + hw, x), pt(r, t + hw, x - 0.04), pt(r, t - hw, x - 0.04)]; };
        const a = f(0), b = f(1), out = [1, 0, 0], side = sub(pt(1, 1, 0), pt(1, 0, 0));
        B.face(a[1], a[2], b[2], b[1], out, sm); B.face(a[0], a[1], b[1], b[0], add(out, side, -1), sm); B.face(a[2], a[3], b[3], b[2], add(out, side), sm);
        B.face(a[3], a[4], b[4], b[3], side, 'darkSpoke'); B.face(a[5], a[0], b[0], b[5], side.map(q => -q), 'darkSpoke');
      }
    };
    const n = w.n || 5, x0 = h - 0.034, x1 = h - 0.022;
    if (w.style === 'net') {                // mesh: two sets of thin spokes leaning opposite ways
      for (let i = 0; i < 9; i++) for (const s of [-1, 1]) {
        const a = (i + 0.25 * s) / 9 * TAU, w0 = 0.017, t = 0.34 * s, end = r => { const q = a + t * (r - 0.2) / 0.75; return [ri * r * Math.cos(q), ri * r * Math.sin(q), -Math.sin(q), Math.cos(q)]; };
        const A = end(0.17), C = end(0.95), P = ([y, z, ty, tz], k, x) => [x, y + ty * k, z + tz * k];
        B.face(P(A, -w0 / 2, x0 + 0.012), P(A, w0 / 2, x0 + 0.012), P(C, w0 / 2, x1 + 0.012), P(C, -w0 / 2, x1 + 0.012), [1, 0, 0], sm);
        for (const k of [-1, 1]) B.face(P(A, k * w0 / 2, x0 + 0.012), P(C, k * w0 / 2, x1 + 0.012), P(C, k * w0 / 2, x1 - 0.03), P(A, k * w0 / 2, x0 - 0.03), [0, A[2] * k, A[3] * k], 'darkSpoke');
      }
      return B;
    }
    if (dish) for (let i = 0; i < n; i++) spoke(i / n * TAU, 0.07, 0.05, 0, h - 0.085, h - 0.09, 0.13, 0.78);
    else
    for (let i = 0; i < n; i++) {
      const a = i / n * TAU;
      if (w.style === 'twin') { spoke(a - 0.13, 0.034, 0.026, -0.022, x0, x1); spoke(a + 0.13, 0.034, 0.026, 0.022, x0, x1); }
      else if (w.style === 'blade') spoke(a, 0.085, 0.05, 0.075, x0, x1);
      else if (w.style === 'slab') spoke(a, 0.075, 0.115, 0, x0 - 0.035, x1);
      else spoke(a, 0.05, 0.036, 0, x0, x1);
    }
    return B;
  }

  // The wheels a garage sells, in the order of LOOKS.rims. Drawn at one size and scaled to the car.
  const RIMS = [null, { style: 'slab', n: 5 }, { style: 'net' }, { style: 'blade', n: 9 }, { style: 'dish', n: 5 }, { style: 'cover' }], UNIT = { r: 0.35, w: 0.26, wall: 0.73 };
  const twoSides = left => { const right = Builder(); for (let i = 0; i < left.mat.length; i++) { const q = left.pos.slice(i * 9, i * 9 + 9); right.tri([-q[0], q[1], q[2]], [-q[6], q[7], q[8]], [-q[3], q[4], q[5]], MNAME[left.mat[i]]); } return [toGeometry(finish(left, 0)), toGeometry(finish(right, 0))]; };
  const rimSet = []; let plainWheel = null;
  const rims = i => rimSet[i] || (rimSet[i] = twoSides(wheelSoup({ ...UNIT, ...RIMS[i] }, true)));

  // ---------------------------------------------------------------- shared details
  function mirrorArm(B, K, m, s = 1, q = 0.9, at = K.S.side.at(q, 0.2)) {
    const [x, y, z] = at;
    B.box(x - 0.05, x + 0.06, y - 0.02, y + 0.004, z - 0.03, z + 0.03, 'trim', 'mirrorL', { c: 0.006 });
    const lean = q => [q[0], q[1], q[2] - (q[0] - x) * 0.35];
    B.box(x + 0.005, x + 0.155 * s, y - 0.01, y + 0.105 * s, z - 0.045, z + 0.05, m, 'mirrorL', { c: 0.024, f: lean });
    B.box(x + 0.022, x + 0.14 * s, y + 0.008, y + 0.09 * s, z - 0.052, z - 0.04, 'chrome', 'mirrorL', { c: 0.002, f: lean });
  }
  // Exhaust tip: opening at z, facing back, with a glowing throat.
  const pipe = (B, x, y, z, r, p = 'body', len = 0.16, m = 'steel', seg = 14) =>
    B.lathe([[0.05, 0, 'pipe'], [0.05, r * 0.82, 'mesh'], [0, r * 0.86, m], [-0.004, r * 0.95, m], [0.002, r, m], [len, r * 0.96, m]], [x, y, z], 'z', seg, p);
  // Round lamp facing back (dir -1) or forward (dir 1).
  function round(B, x, y, z, r, dir, m, p = 'body', ring = 'gloss', seg = 16) {
    const pr = dir > 0 ? [[-0.04, r * 1.18, ring], [0.012, r * 1.18, ring], [0.012, r, m], [0.02, r * 0.6, m], [0.024, 0, m]] : [[-0.024, 0, m], [-0.02, r * 0.6, m], [-0.012, r, ring], [-0.012, r * 1.18, ring], [0.04, r * 1.18, ring]];
    B.lathe(pr, [x, y, z], 'z', seg, p);
  }
  // Round lamp let into a curved surface, facing the way the surface faces. prof: [height off the skin, radius, material of the band that starts here].
  function inset(B, S, u, w, prof, seg = 18, p = 'body') {
    const e = 1e-3, o = S.at(u, w), n = unit(cross(sub(S.at(u + e, w), S.at(u - e, w)), sub(S.at(u, w + e), S.at(u, w - e)))).map(q => q * S.sign), side = unit(cross([0, 1, 0], n)), up = cross(n, side);
    const at = (h, r, k) => { const g = k / seg * TAU; return add(add(add(o, n, h), side, Math.cos(g) * r), up, Math.sin(g) * r); };
    for (let i = 0; i < prof.length - 1; i++) for (let k = 0; k < seg; k++) { const [h0, r0, m] = prof[i], [h1, r1] = prof[i + 1]; B.quad(at(h0, r0, k), at(h0, r0, k + 1), at(h1, r1, k + 1), at(h1, r1, k), m, p); }
  }
  // What shows when a car is on its roof: tunnel, rails, cross ribs, sump, exhaust with a silencer, wishbones. Follows the slope of the floor.
  function underside(B, L, d) {
    B.inner = true;
    const arched = d.wheels.filter(w => w.arch), zf = L.fa - 0.04, front = arched.reduce((a, w) => (w.z > a.z ? w : a)), back = arched.reduce((a, w) => (w.z < a.z ? w : a));
    const z1 = front.z - front.arch - 0.04, z0 = back === front ? L.zr + 0.06 : back.z + back.arch + 0.04, big = d.wheels[0].r > 0.45 ? 1.6 : 1;
    const o = (n = 1) => ({ c: 0, n: [1, 1, n], skip: '+y', f: q => [q[0], q[1] + L.P(0, 0, q[2])[1], q[2]] });
    B.box(0, 0.1 * big, -0.03, 0.02, z0 - 0.3, z1 + 0.1, 'frame', 'body', o(2));
    B.box(L.wi - 0.1, L.wi - 0.03, -0.035, 0.02, z0, z1, 'frame', 'body', o(2));
    const ribs = Math.min(6, Math.max(3, Math.round((z1 - z0) / 0.45)));
    for (let i = 0; i < ribs; i++) { const z = lerp(z0 + 0.12, z1 - 0.12, i / (ribs - 1)); B.box(0.27, L.wi - 0.1, -0.018, 0.02, z - 0.03, z + 0.03, 'frame', 'body', o()); }
    B.box(0, 0.2 * big, -0.05, 0.02, front.z - 0.12, Math.min(front.z + 0.3, zf), 'engine', 'body', o());
    // Exhaust: pipe beside the tunnel, silencer behind the back wheels
    const pipeAt = (za, zb) => B.lathe([[0, 0.03 * big, 'steel'], [zb - za, 0.03 * big, 'steel']], [0.185, (L.P(0, 0, za)[1] + L.P(0, 0, zb)[1]) / 2 - 0.02, za], 'z', 6);
    pipeAt(z0 - 0.1, front.z - 0.1);
    if (back !== front) { B.box(0, 0.13 * big, -0.055, 0.02, back.z - 0.13, back.z + 0.13, 'engine', 'body', o()); { const z = Math.max(L.zr + 0.2, L.P(0.65, 0, L.zr)[2] + 0.06); B.box(0.24, 0.6, d.planR[0] > 0.3 ? -0.012 : -0.05, 0.03, z, Math.max(z + 0.18, back.z - back.arch + 0.12), 'steel', 'body', o()); } }
    for (const w of arched) for (const s of [-1, 1]) {   // wishbones, meeting at the hub
      const x1 = w.x - w.w / 2, x0 = 0.26 * big, y0 = L.P(0, 0, w.z)[1] - 0.03;
      B.box(x0, x1, -0.022, 0.022, -0.028, 0.028, 'frame', 'body', { c: 0, f: q => { const t = (q[0] - x0) / (x1 - x0); return [q[0], y0 + q[1] + t * (w.r * 0.62 - y0) * 0.6, w.z + q[2] + s * lerp(0.24, 0.03, t)]; } });
    }
    B.inner = false;
  }
  function engine(B, z0, z1, y, w = 0.26) {
    B.inner = true;
    B.box(0, w, y - 0.22, y - 0.07, z0, z1, 'engine', 'body', { c: 0.02 });
    B.box(0.06, w - 0.02, y - 0.08, y - 0.015, z0 + 0.04, z1 - 0.06, 'rust', 'body', { c: 0.02 });
    B.box(w + 0.08, w + 0.24, y - 0.2, y - 0.05, z0 + 0.02, z0 + 0.26, 'trim', 'body', { c: 0.015 });
    B.lathe([[0, 0.05, 'steel'], [w + 0.18, 0.05, 'steel']], [0, y - 0.05, z1 - 0.02], 'x', 8);
    B.inner = false;
  }
  const seat = (B, x0, x1, y, z) => {
    B.inner = true;
    B.box(x0, x1, y, y + 0.13, z - 0.22, z + 0.25, 'seat', 'body', { c: 0.03 });
    B.box(x0, x1, y + 0.06, y + 0.55, z - 0.36, z - 0.22, 'seat', 'body', { c: 0.03 });
    B.inner = false;
  };
  // Shared by the two big lorries: grille, lamps and mirrors of the cab, and the beam with lamps at the very back.
  function truckFace(B, L, K) {
    const { front, side } = L.S;
    B.strip(front, [[0.64, 0.5, 0.72], [0.96, 0.5, 0.74]], 0.012, 'head', 'body', { edge: 'dark' });
    B.strip(front, [[0.7, 0.32, 0.4], [0.96, 0.32, 0.4]], 0.014, 'turn', 'frontBumper');
    B.strip(front, [[0, 0.5, 0.92], [0.56, 0.5, 0.92]], 0.01, 'mesh', 'body', { edge: 'steel' });
    for (const v of [0.58, 0.69, 0.8]) B.strip(front, [[0, v, v + 0.03], [0.54, v, v + 0.03]], 0.022, 'steel');
    B.strip(front, [[0, 0.12, 0.3], [0.5, 0.12, 0.3]], 0.008, 'mesh', 'frontBumper', { edge: 'steel' });
    for (const a of [0.2, 0.7]) { const p = K.at(a, 1, 0.97); B.box(p[0] - 0.06, p[0] + 0.06, p[1], p[1] + 0.05, p[2] - 0.05, p[2] + 0.05, 'amber', 'body', { c: 0 }); }
    handle(B, side, L.zf - 1.7, 0.86, 'trim');
    B.box(L.W(L.zf) - 0.02, L.W(L.zf) + 0.17, 1.75, 2.25, L.zf - 0.4, L.zf - 0.31, 'clad', 'mirrorL', { c: 0.02 });
  }
  function trailerTail(B, z, w, y) {
    B.box(0, w, y - 0.12, y + 0.06, z - 0.06, z + 0.06, 'clad', 'rearBumper', { c: 0.015, n: [4, 1, 1] });
    for (const x of [w - 0.5]) B.box(x, x + 0.05, y, 1.12, z - 0.02, z + 0.06, 'frame', 'rearBumper', { c: 0 });
    B.box(w - 0.36, w - 0.14, y - 0.09, y + 0.03, z - 0.08, z - 0.055, 'tail', 'rearBumper', { c: 0 });
    B.box(w - 0.12, w - 0.01, y - 0.09, y + 0.03, z - 0.08, z - 0.055, 'turn', 'rearBumper', { c: 0 });
    B.box(0, 0.26, y - 0.08, y + 0.03, z - 0.08, z - 0.055, 'plate', 'rearBumper', { c: 0 });
    B.box(w - 0.42, w, 0.3, 0.98, z + 0.62, z + 0.65, 'rubber', 'body', { c: 0 });
  }
  const handle = (B, S, s, v, m = 'gloss') => B.strip(S, [[s - 0.09, v - 0.014, v + 0.014], [s + 0.09, v - 0.014, v + 0.018]], 0.014, m, 'doorL');

  // ---------------------------------------------------------------- what the garage sells: wings, body kits, hoods
  // All cut to the car they go on: they follow its own edges, sills and arches. A car can draw any of them itself (`own` in its definition).
  function dressUp(B, L, K, d) {
    const own = d.own || [], kind = d.wingOn || 'deck', zr = L.zr, top = L.S.top;
    const option = (name, fn) => { if (!own.includes(name)) B.wearing(name, fn); };
    // The trailing edge a wing stands on: boot lid, roof, or the tailboard of a flatbed.
    const edge = kind === 'deck' ? a => L.P(a, 1, zr) : kind === 'roof' ? a => K.at(a, 1, 0) : a => [a * 1.03, 1.325, -2.5];
    const along = (prof, end, n = 5, thin = 0.35) => Array.from({ length: n + 1 }, (_, i) => { const a = end * i / n, e = edge(a), k = kind === 'bed' ? 1 : lerp(1, thin, Math.pow(i / n, 4)); return prof.map(([z, y]) => [e[0], e[1] + y * k, e[2] + z * (i === n ? 0.8 : 1)]); });
    const lip = { deck: [[0.16, -0.012], [-0.004, 0.05], [-0.028, 0.046], [-0.012, -0.03]], roof: [[0.12, -0.012], [0, 0.022], [-0.15, 0.012], [-0.156, -0.006], [0, -0.035]], bed: [[0.05, -0.01], [0.02, 0.05], [-0.07, 0.075], [-0.075, 0.055], [-0.03, -0.02]] }[kind];
    const duck = { deck: [[0.4, -0.02], [0.14, 0.05], [-0.05, 0.15], [-0.078, 0.142], [-0.03, 0.02], [-0.01, -0.05]], roof: [[0.22, -0.012], [0.04, 0.05], [-0.28, 0.075], [-0.3, 0.05], [0, -0.05]], bed: [[0.16, 0.0], [0.03, 0.05], [-0.09, 0.15], [-0.115, 0.14], [-0.05, 0.0]] }[kind];
    option('wing1', () => B.sweep(along(lip, 0.93), 'gloss', 'wing'));
    option('wing2', () => B.sweep(along(duck, kind === 'deck' ? 0.97 : 0.95), 'paint', 'wing'));
    option('wing3', () => {
      const e = edge(0.45), W = kind === 'roof' ? edge(0.9)[0] * 1.12 : d.half * 0.9, Y = kind === 'roof' ? e[1] + 0.16 : e[1] + (kind === 'bed' ? 0.36 : clamp(d.roofY - e[1] - 0.06, 0.22, 0.34)), Z = e[2] + (kind === 'roof' ? -0.06 : 0.1);
      const blade = (y, z, w, ch) => B.sweep([0, 0.35, 0.7, 1].map(q => [[ch * 0.5, -0.004], [ch * 0.25, 0.026], [-ch * 0.5, 0.05], [-ch * 0.52, 0.036], [0, -0.012]].map(([dz, dy]) => [q * w, y + dy - 0.03 * (1 - q * q) * (kind === 'roof' ? 0 : 1), z + dz])), 'second', 'wing');
      blade(Y, Z, W, 0.27);
      if (d.biplane) blade(Y - 0.1, Z + 0.1, W, 0.18);
      B.box(W - 0.004, W + 0.012, Y - 0.11, Y + 0.075, Z - 0.17, Z + 0.17, 'gloss', 'wing', { c: 0, f: q => [q[0], q[1] < Y - 0.05 && q[2] < Z ? q[1] + 0.05 : q[1], q[2]] });
      const x = W * 0.52, foot = edge(clamp(x / edge(1)[0], 0, 0.9)), lean = kind === 'roof' ? 0.12 : 0.1;
      B.sweep([[foot[1] - 0.03, lean], [Y - 0.01, 0]].map(([y, dz]) => [[-0.012, -0.075], [0.012, -0.075], [0.012, 0.075], [-0.012, 0.075]].map(([dx, z]) => [x + dx, y, Z + z + dz * (kind === 'roof' ? 1 : 0.6)])), 'gloss', 'wing');
    });

    // Body kits. Splitter and sills are blades standing off the lower edge; the diffuser is a ramp with fins.
    const sill = (out, drop, m) => {
      const z0 = L.zr + 0.02, a = d.wheels.filter(w => w.arch).map(w => [w.z - w.arch - 0.05, w.z + w.arch + 0.05]), lo = a.length > 1 ? Math.min(...a.map(q => q[1])) : L.zr + 0.05, hi = Math.max(...a.map(q => q[0])), n = 4;
      if (lo < z0) return;
      B.sweep(Array.from({ length: n + 1 }, (_, i) => { const s = lerp(lo, hi, i / n), p = L.P(1, 0, s), q = L.P(1, 0.17, s), k = i === 0 ? 1.25 : i === n ? 0.7 : 1; return [[q[0] - 0.03, q[1], q[2]], [q[0] + out * 0.55 * k, q[1] - 0.03, q[2]], [p[0] + (out + 0.03) * k, p[1] - drop, p[2]], [p[0] - 0.05, p[1] - drop - 0.012, p[2]]]; }), m, 'skirtL');
    };
    const splitter = (out, m) => {
      const at = [...[0, 0.35, 0.65, 0.9, 1].map(a => L.P(a, 0, L.zf)), L.P(1, 0, L.zf - 0.16), L.P(1, 0, L.fa + 0.03)], part = d.frontBumper ? 'frontBumper' : 'body';
      B.sweep(at.map((p, i) => { const q = at[Math.min(i + 1, at.length - 1)], b = at[Math.max(i - 1, 0)], t = i === 0 ? [1, 0, 0] : unit([q[0] - b[0], 0, q[2] - b[2]]), nx = -t[2], nz = t[0], k = i > 4 ? 0.6 : 1; return [[-0.1, 0.035], [0.02, 0.03], [out * k, 0.008], [out * k, -0.016], [-0.1, -0.02]].map(([o, y]) => [Math.max(0, p[0] + nx * o), p[1] + y, p[2] + nz * o]); }), m, part);
    };
    const canard = (v, len) => { const p = L.P(1, v, L.zf - 0.1), q = L.P(1, v, L.zf - 0.1 - len); B.sweep([[p, 0.03, 0], [q, 0.1, 0.07]].map(([e, o, y]) => [[e[0] - 0.05, e[1] + y - 0.008, e[2]], [e[0] + o, e[1] + y + 0.012, e[2]], [e[0] + o, e[1] + y + 0.026, e[2]], [e[0] - 0.05, e[1] + y + 0.012, e[2]]]), 'gloss', 'frontBumper'); };
    const diffuser = (drop, fins) => {
      if (!d.rearBumper) return;
      B.sweep([0, 0.4, 0.75, 0.93].map(a => { const p = L.P(a, 0, zr); return [[p[0], p[1] + 0.05, p[2] - 0.035], [p[0], p[1] + 0.012, p[2] - 0.05], [p[0], p[1] - drop, p[2] + 0.34], [p[0], p[1] - drop + 0.03, p[2] + 0.36]]; }), 'gloss', 'rearBumper');
      for (const a of fins) { const p = L.P(a, 0, zr); B.box(p[0] - 0.007, p[0] + 0.007, p[1] - drop - 0.03, p[1] + 0.03, p[2] - 0.045, p[2] + 0.34, 'gloss', 'rearBumper', { c: 0, f: q => [q[0], q[2] < p[2] && q[1] < p[1] - drop ? q[1] + drop + 0.01 : q[1], q[2]] }); }
    };
    option('kit1', () => { sill(0.05, 0.035, 'gloss'); splitter(0.075, 'gloss'); canard(0.24, 0.24); diffuser(0.045, [0.16, 0.4, 0.64]); });
    option('kit2', () => {
      const m = d.archMat || 'paint';
      sill(0.085, 0.045, m === 'paint' ? 'gloss' : m); splitter(0.11, 'gloss'); canard(0.2, 0.26); canard(0.38, 0.2); diffuser(0.055, [0.1, 0.3, 0.5, 0.7]);
      for (const w of d.wheels) {
        const R = w.arch || w.r + 0.075, cy = w.r + (w.up || 0), n = 12, low = w.arch ? Math.asin(clamp((cy - L.bot(w.z) - 0.03) / (R + 0.05), 0, 0.7)) : -0.12;
        const skin = (r, g) => { if (!w.arch) return [w.x + w.w / 2 - 0.03, cy + Math.sin(g) * r, w.z + Math.cos(g) * r]; const s = w.z + Math.cos(g) * r, y = cy + Math.sin(g) * r, b = L.bot(s); return L.P(1, clamp((y - b) / (L.top(s) - b), 0, 0.93), s); };
        const rings = Array.from({ length: n + 1 }, (_, i) => {
          const g = lerp(-low, Math.PI + low, i / n), e = 0.55 + 0.45 * Math.sin(clamp((g + low) / (Math.PI + 2 * low), 0, 1) * Math.PI), foot = skin(R + 0.13, g), hem = skin(R, g), x = Math.max(foot[0], hem[0]), lipP = r => [cy + Math.sin(g) * r, w.z + Math.cos(g) * r];
          const [ya, za] = lipP(R + 0.055), [yb, zb] = lipP(R - 0.008);
          return [[foot[0] - 0.012, foot[1], foot[2]], [x + 0.052 * e + 0.012, ya, za], [x + 0.075 * e, yb, zb], [hem[0] - 0.05, yb, zb]];
        });
        B.sweep(rings, m);
        for (let i = 2; i < n; i += 2) { const a = rings[i], p = a[0].map((q, j) => lerp(q, a[1][j], 0.42)); B.box(p[0] - 0.01, p[0] + 0.012, p[1] - 0.009, p[1] + 0.009, p[2] - 0.009, p[2] + 0.009, 'dark', 'body', { c: 0, skip: '-x' }); }
      }
    });

    // Hoods. Vents are two raked banks of slats over a dark opening; the scoop is a tapering hump with its mouth to the wind.
    const [h0, h1, hw] = d.hood, mid = lerp(h0, h1, d.ventAt || 0.5), len = Math.min(0.42, (h1 - h0) * 0.42), a0 = 0.2, a1 = Math.min(0.62, hw - 0.08);
    option('hood1', () => {
      B.strip(top, [[a0 - 0.02, mid - len / 2, mid + len / 2], [a1 + 0.02, mid - len / 2 - 0.09, mid + len / 2 - 0.09]], 0.004, 'gap', 'hood');
      for (let i = 0; i < 4; i++) { const s = mid - len / 2 + len * (i + 0.12) / 4; B.strip(top, [[a0, s, s + len * 0.14], [a1, s - 0.09, s + len * 0.14 - 0.09]], 0.022, 'paint', 'hood'); }
    });
    option('hood2', () => {
      const [w, H] = d.scoop || [0.27, 0.1], s0 = lerp(h0, h1, 0.12), s1 = lerp(h0, h1, d.scoopAt || 0.62), ring = (t, k = 1, sink = 0) => { const s = lerp(s0, s1, t), y = x => L.P(clamp(x / L.X(1, s, 1), 0, 1), 1, s)[1] - 0.004, u = w * lerp(0.72, 1, t) * k, hi = y(0) + H * smooth(-0.1, 0.85, t) * k; return [[0, y(0) - 0.02, s + sink], [0, hi, s + sink], [u * 0.78, hi - 0.012, s + sink], [u, y(u), s + sink]]; };
      B.sweep([0, 0.3, 0.65, 1].map(t => ring(t)), 'paint', 'hood');
      const a = ring(1), b = ring(1, 0.84, 0.004); b[3][1] += 0.012; b[0][1] += 0.03; B.face(b[0], b[1], b[2], b[3], [0, 0, 1], 'gap', 'hood');
    });
  }

  // ---------------------------------------------------------------- an open cockpit
  function openShape(L, c) { return { at: (a, v, q) => L.P(a, 1, lerp(c.open[0], c.open[1], q)), inside: () => false }; }
  function cockpit(B, L, c) {
    const [z0, z1] = c.open, w = c.wide, rim = (a, s) => L.P(a, 1, s), ss = [0, 0.25, 0.5, 0.75, 1].map(t => lerp(z0, z1, t)), as = [0, 0.35, 0.7, 1].map(t => t * w), y0 = L.bot((z0 + z1) / 2) + 0.05;
    // Tub: padded sides, floor, and a bulkhead at each end.
    for (let i = 0; i < 4; i++) { const a = rim(w, ss[i]), b = rim(w, ss[i + 1]), dn = (p, y, x) => [p[0] - x, y, p[2]]; B.face(a, b, dn(b, b[1] - 0.09, 0.03), dn(a, a[1] - 0.09, 0.03), [-1, 0.2, 0], 'leather'); B.face(dn(a, a[1] - 0.09, 0.03), dn(b, b[1] - 0.09, 0.03), dn(b, y0, 0.06), dn(a, y0, 0.06), [-1, 0, 0], 'trim'); }
    for (const [s, dir] of [[z0, 1], [z1, -1]]) for (let i = 0; i < 3; i++) { const a = rim(as[i], s), b = rim(as[i + 1], s); B.face(a, b, [b[0], y0, s], [a[0], y0, s], [0, 0, dir], dir > 0 ? 'leather' : 'trim'); }
    B.face([0, y0, z0], [w * L.W((z0 + z1) / 2), y0, z0], [w * L.W((z0 + z1) / 2), y0, z1], [0, y0, z1], [0, 1, 0], 'trim');
    const yd = L.P(0, 1, z1)[1];
    B.box(0, w * 0.86, yd - 0.17, yd + 0.012, z1 - 0.2, z1 + 0.04, 'leather', 'body', { c: 0.03, n: [2, 1, 1] });   // dash
    B.box(0, 0.075, y0, y0 + 0.24, z0 + 0.04, z1 - 0.1, 'leather', 'body', { c: 0.03 });
    const seatZ = z0 + 0.24, x = c.seatX;
    B.box(x - 0.2, x + 0.2, y0, y0 + 0.14, seatZ - 0.05, seatZ + 0.45, 'seat', 'body', { c: 0.05 });
    B.box(x - 0.2, x + 0.2, y0 + 0.08, yd + 0.12, seatZ - 0.15, seatZ, 'leather', 'body', { c: 0.05, f: q => [q[0], q[1], q[2] - (q[1] - y0) * 0.22] });
    // Roll hoop behind each seat
    const hoop = Array.from({ length: 9 }, (_, i) => { const g = Math.PI * i / 8, cx = x - Math.cos(g) * 0.17, cy = yd - 0.02 + Math.pow(Math.sin(g), 0.7) * c.hoop; return [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([p, q]) => [cx - Math.cos(g) * p * 0.019, cy + Math.sin(g) * p * 0.019, z0 - 0.02 + q * 0.019]); });
    B.sweep(hoop, 'steel');
  }
  // Only one side has a wheel and a driver, so these are added after mirroring. Left-hand drive: +x.
  function driver(B, L, c) {
    const [z0, z1] = c.open, x = c.seatX, yd = L.P(0, 1, z1)[1], z = z0 + 0.3, ball = (y, r, zz, m, seg = 10) => B.lathe([-1, -0.7, -0.25, 0.25, 0.7, 1].map(t => [t * r, Math.sqrt(Math.max(0, 1 - t * t)) * r, m]), [x, y, zz], 'y', seg);
    const ring = Array.from({ length: 13 }, (_, i) => { const g = i / 12 * TAU; return [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([p, q]) => { const r = 0.165 + p * 0.014, y = Math.cos(g) * r, zz = q * 0.014; return [x + Math.sin(g) * r, yd - 0.03 + y * 0.93 - zz * 0.35, z1 - 0.3 + y * 0.35 + zz * 0.93]; }); });
    B.sweep(ring, 'rubber', 'body', false);
    B.box(x - 0.018, x + 0.018, yd - 0.16, yd + 0.08, z1 - 0.36, z1 - 0.25, 'steel', 'body', { c: 0 });
    B.box(x - 0.2, x + 0.2, yd - 0.4, yd + 0.13, z - 0.13, z + 0.08, 'overall', 'body', { c: 0.07, f: q => [x + (q[0] - x) * (q[1] > yd ? 0.8 : 1), q[1], q[2]] });
    for (const s of [-1, 1]) B.sweep([[x + s * 0.19, yd + 0.04, z], [x + s * 0.25, yd - 0.14, z + 0.2], [x + s * 0.14, yd - 0.02, z1 - 0.32]].map(p => [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([a, b]) => [p[0] + a * 0.046, p[1] + b * 0.046, p[2]])), 'overall');
    ball(yd + 0.26, 0.128, z - 0.02, 'helmet'); B.box(x - 0.095, x + 0.095, yd + 0.235, yd + 0.295, z + 0.07, z + 0.115, 'gloss', 'body', { c: 0.02 });
  }

  // ---------------------------------------------------------------- the cars
  // ends: [rear, front] z. bot/top/W/crown: curves along z of sill height, shoulder height, half width, extra height at the centre.
  // sec: how far the side tucks in, by height. nose/tail: how far the end sets back, by height. planF/planR: corner rounding in plan.
  // hood/boot: [z0, z1, half width as a share]. door: [z0, z1]. split: height where the bumpers part from the body.
  // cab: glasshouse; cowl/head are the foot and top of the windscreen, base/tail the foot and top of the rear glass.
  const DEFS = {
    tamarin: {
      ends: [-2.25, 2.25],
      wheels: [{ x: 0.83, z: 1.37, r: 0.345, w: 0.25, arch: 0.39, style: 'twin', n: 5, rim: 'alloy' }, { x: 0.83, z: -1.3, r: 0.355, w: 0.28, arch: 0.4, style: 'twin', n: 5, rim: 'alloy' }],
      bot: [[-2.25, 0.3], [-1.75, 0.21], [-0.9, 0.17], [0.9, 0.16], [1.8, 0.16], [2.25, 0.19]],
      top: [[-2.25, 0.955], [-2.05, 0.94], [-1.7, 0.925], [-1.25, 0.92], [-0.7, 0.865], [0, 0.825], [0.8, 0.81], [1.37, 0.8], [1.85, 0.72], [2.25, 0.6]],
      W: [[-2.25, 0.9], [-1.9, 0.945], [-1.3, 0.965], [-0.6, 0.915], [0, 0.9], [0.7, 0.91], [1.37, 0.95], [1.8, 0.93], [2.25, 0.83]],
      crown: [[-2.25, 0.02], [-1.5, 0.04], [0.8, 0.05], [1.6, 0.07], [2.25, 0.06]],
      sec: [[0, 0.075], [0.1, 0.035], [0.3, 0.018], [0.52, 0.004], [0.68, 0], [0.76, 0.012], [0.9, 0.04], [1, 0.085]],
      nose: [[0, 0.05], [0.15, 0], [0.45, 0.01], [0.62, 0.05], [0.85, 0.12], [1, 0.22]],
      tail: [[0, 0.2], [0.24, 0.05], [0.4, 0], [0.54, 0.01], [0.62, 0.05], [0.86, 0.06], [0.95, 0.012], [1, 0]],
      planF: [0.42, 2.2], planR: [0.2, 3], flare: 0.018, rows: [0.26, 0.62, 0.76, 0.88, 0.95],
      cols: [0.25, 0.5, 0.9, 0.97], sillV: 0.1, sillMat: 'clad', split: 0.54, frontBumper: 1, rearBumper: 1,
      hood: [0.93, 2.02, 0.74], boot: [-2.12, -1.86, 0.74], door: [-0.52, 0.8],
      relief: (a, s) => 0.022 * smooth(0.62, 0.5, a) * smooth(0.8, 1.1, s) * smooth(2.2, 1.7, s),
      cab: {
        cowl: 0.86, head: 0.06, base: -1.82, tail: -0.62, sf: 0.2, sr: 0.12, bulge: 0.02, crown: 0.035, bowR: 0.045, bowF: 0.015, ag: 0.86,
        xb: [[0, 0.64], [0.3, 0.755], [0.55, 0.8], [1, 0.79]], xr: [[0, 0.47], [0.5, 0.56], [1, 0.55]], roof: [[0, 1.215], [0.45, 1.243], [1, 1.215]],
        win: [[0.36, 0.445, 'body'], [0.465, 0.965, 'doorL']], pillar: 'paint', aPillar: 'gloss',
      },
      extra(B, L, K) {
        const { rear, front, side, top } = L.S;
        // Tail: one thin blade of light across the car that folds down at each end, like a staple.
        B.strip(rear, [[0, 0.6, 0.88], [0.9, 0.62, 0.88], [0.975, 0.66, 0.86]], 0.004, 'gloss');
        B.strip(rear, [[0, 0.785, 0.83], [0.84, 0.785, 0.83]], 0.016, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0.84, 0.64, 0.83], [0.955, 0.67, 0.82]], 0.016, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0.3, 0.655, 0.7], [0.8, 0.655, 0.7]], 0.01, 'ruby');
        B.strip(rear, [[0, 0.36, 0.5], [0.29, 0.36, 0.5]], 0.006, 'gap', 'rearBumper');
        B.strip(rear, [[0, 0.375, 0.485], [0.265, 0.375, 0.485]], 0.012, 'plate', 'rearBumper');
        B.strip(rear, [[0, 0.02, 0.27], [0.62, 0.02, 0.27], [0.74, 0.05, 0.22]], 0.008, 'clad', 'rearBumper');
        B.strip(rear, [[0.8, 0.2, 0.44], [0.93, 0.24, 0.44]], 0.006, 'mesh', 'rearBumper', { edge: 'gloss' });
        for (const x of [0.3, 0.46]) B.box(x, x + 0.014, 0.275, 0.42, -2.17, -1.9, 'clad', 'rearBumper', { c: 0.003 });
        for (const x of [0.085, 0.2]) pipe(B, x, 0.375, -2.24, 0.05, 'rearBumper');
        // Face: slim lamps running back into the wings, low wide mouth.
        B.strip(front, [[0.52, 0.72, 0.8], [0.7, 0.68, 0.84], [0.95, 0.66, 0.86], [0.99, 0.7, 0.84]], 0.004, 'gloss');
        B.strip(front, [[0.56, 0.74, 0.785], [0.72, 0.72, 0.8], [0.94, 0.71, 0.82]], 0.012, 'head', 'body', { edge: 'lens' });
        B.strip(front, [[0, 0.14, 0.46], [0.5, 0.14, 0.44], [0.62, 0.18, 0.38]], 0.004, 'mesh', 'frontBumper', { edge: 'gloss' });
        B.strip(front, [[0, 0.29, 0.315], [0.56, 0.28, 0.305]], 0.014, 'trim', 'frontBumper');
        B.strip(front, [[0.72, 0.16, 0.46], [0.9, 0.2, 0.44]], 0.004, 'mesh', 'frontBumper', { edge: 'gloss' });
        B.strip(front, [[0, 0, 0.06], [0.6, 0, 0.06], [0.97, 0, 0.07]], 0.03, 'clad', 'frontBumper');
        B.strip(side, [[0.84, 0.3, 0.68], [0.9, 0.24, 0.7]], 0.005, 'mesh', 'body', { edge: 'gloss' });
        B.strip(side, [[-0.8, 0.02, 0.09], [0.86, 0.02, 0.09]], 0.022, 'clad');
        B.wearing('hood0', () => { for (const s of [1.2, 1.29, 1.38]) B.strip(top, [[0.3, s, s + 0.05], [0.56, s - 0.04, s + 0.01]], 0.005, 'mesh', 'hood'); });
        handle(B, side, -0.3, 0.84);
        mirrorArm(B, K, 'gloss');
        engine(B, 1.05, 1.75, 0.72);
        B.lathe([[0, 0.27, 'rubber'], [0.12, 0.27, 'rubber'], [0.12, 0.17, 'steel'], [0.08, 0, 'steel']], [0.3, 0.7, -1.84], 'y', 10);
      },
    },

    kittiwake: {
      wingOn: 'roof', own: ['wing1'], archMat: 'clad', scoop: [0.22, 0.085],
      ends: [-1.95, 1.95],
      wheels: [{ x: 0.76, z: 1.27, r: 0.315, w: 0.22, arch: 0.36, style: 'slab', n: 6, rim: 'white', wall: 0.72 }, { x: 0.76, z: -1.2, r: 0.315, w: 0.22, arch: 0.36, style: 'slab', n: 6, rim: 'white', wall: 0.72 }],
      bot: [[-1.95, 0.27], [-1.5, 0.2], [0, 0.18], [1.5, 0.18], [1.95, 0.22]],
      top: [[-1.95, 0.89], [-1.5, 0.905], [-0.8, 0.895], [0, 0.88], [0.9, 0.86], [1.27, 0.84], [1.65, 0.78], [1.95, 0.68]],
      W: [[-1.95, 0.8], [-1.6, 0.845], [-1.2, 0.86], [-0.5, 0.835], [0, 0.83], [0.6, 0.835], [1.27, 0.855], [1.6, 0.84], [1.95, 0.76]],
      crown: [[-1.95, 0], [0.9, 0.05], [1.6, 0.075], [1.95, 0.06]],
      sec: [[0, 0.06], [0.12, 0.02], [0.4, 0.004], [0.6, 0], [0.7, 0.018], [0.9, 0.035], [1, 0.07]],
      nose: [[0, 0.05], [0.18, 0], [0.45, 0.01], [0.6, 0.03], [0.85, 0.06], [1, 0.14]],
      tail: [[0, 0.12], [0.22, 0.02], [0.42, 0], [0.56, 0.02], [0.62, 0.05], [1, 0.08]],
      planF: [0.36, 2.3], planR: [0.18, 3], flare: 0.012, lip: [0.055, 0.02, 'clad'], rows: [0.28, 0.6, 0.7, 0.84, 0.94],
      cols: [0.25, 0.5, 0.9, 0.97], sillV: 0.12, sillMat: 'clad', split: 0.5, frontBumper: 1, rearBumper: 1,
      hood: [1.05, 1.78, 0.78], door: [-0.45, 0.86],
      relief: (a, s) => 0.03 * smooth(0.36, 0.24, a) * smooth(1.0, 1.15, s) * smooth(1.85, 1.5, s),
      cab: {
        cowl: 1.0, head: 0.38, base: -1.84, tail: -1.42, sf: 0.17, sr: 0.1, bulge: 0.018, crown: 0.03, bowR: 0.02, bowF: 0.01, ag: 0.84,
        xb: [[0, 0.7], [0.35, 0.765], [1, 0.755]], xr: [[0, 0.585], [0.5, 0.625], [1, 0.6]], roof: [[0, 1.345], [0.55, 1.388], [1, 1.36]],
        win: [[0.14, 0.42, 'body'], [0.445, 0.965, 'doorL']], pillar: 'paint', aPillar: 'gloss', roofMat: 'roofBlack', rearPart: 'boot',
      },
      extra(B, L, K) {
        const { rear, front, side, top } = L.S, R = K.S.rear;
        // Tail: tall hockey sticks, climbing the pillars and kicking inward at the bumper.
        B.strip(rear, [[0.6, 0.61, 0.75], [0.78, 0.59, 0.98], [0.97, 0.6, 0.98]], 0.006, 'gloss');
        B.strip(rear, [[0.65, 0.64, 0.71], [0.82, 0.62, 0.72]], 0.018, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0.82, 0.62, 1], [0.94, 0.64, 1]], 0.018, 'tail', 'body', { edge: 'ruby' });
        B.strip(R, [[0.835, 0.0, 0.93], [1, 0.0, 0.9]], 0.006, 'gloss', 'boot');
        B.strip(R, [[0.89, 0.02, 0.84], [0.975, 0.02, 0.8]], 0.018, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0, 0.56, 0.575], [0.5, 0.56, 0.575]], 0.003, 'gap', 'boot');
        B.strip(rear, [[0, 0.66, 0.84], [0.33, 0.66, 0.84]], 0.004, 'gap', 'boot');
        B.strip(rear, [[0, 0.68, 0.82], [0.29, 0.68, 0.82]], 0.01, 'plate', 'boot');
        B.strip(rear, [[0, 0.02, 0.28], [0.6, 0.02, 0.28], [0.8, 0.06, 0.24]], 0.01, 'clad', 'rearBumper');
        B.strip(rear, [[0.68, 0.32, 0.38], [0.88, 0.33, 0.38]], 0.008, 'ruby', 'rearBumper');
        pipe(B, 0.075, 0.33, -1.99, 0.056, 'rearBumper', 0.2);
        // Roof spoiler with end plates
        B.wearing('wing1', () => { const flick = q => [q[0], q[1] + (q[2] < -1.66 ? 0.028 : 0) - q[0] * q[0] * 0.07, q[2] + q[0] * q[0] * 0.12];
        B.box(0, 0.6, 1.325, 1.36, -1.8, -1.38, 'gloss', 'wing', { c: 0.01, n: [3, 1, 2], f: flick }); });
        B.strip(R, [[0, 0.9, 0.935], [0.2, 0.9, 0.935]], 0.02, 'tail');
        // Face: a big and a small rally lamp each side in a dark band, honest little grille.
        B.strip(front, [[0, 0.62, 0.86], [0.5, 0.6, 0.88], [0.93, 0.58, 0.9], [0.985, 0.64, 0.84]], 0.004, 'gloss');
        for (const [a, q] of [[0.76, 0.082], [0.48, 0.056]]) { const e = L.S.front.at(a, 0.74); round(B, e[0], e[1], e[2] + 0.012, q, 1, 'head', 'body', 'dark', 16); }
        B.strip(front, [[0, 0.12, 0.44], [0.5, 0.12, 0.42], [0.62, 0.18, 0.36]], 0.004, 'mesh', 'frontBumper', { edge: 'gloss' });
        for (const v of [0.22, 0.32]) B.strip(front, [[0, v, v + 0.025], [0.54, v, v + 0.025]], 0.014, 'trim', 'frontBumper');
        const f = L.P(0.8, 0.28, L.zf); round(B, f[0], f[1], f[2] + 0.004, 0.05, 1, 'lens', 'frontBumper', 'clad', 12);
        B.strip(front, [[0, 0, 0.07], [0.97, 0, 0.07]], 0.024, 'clad', 'frontBumper');
        B.strip(side, [[-0.8, 0.02, 0.1], [0.86, 0.02, 0.1]], 0.02, 'clad');
        B.strip(top, [[0, 1.28, 1.34], [0.2, 1.27, 1.33]], 0.006, 'mesh', 'hood');
        handle(B, side, -0.27, 0.82);
        mirrorArm(B, K, 'gloss');
        engine(B, 1.15, 1.6, 0.74, 0.22);
        B.box(0, 0.5, 0.6, 0.86, -1.7, -1.45, 'seat', 'body', { c: 0.04 });
      },
    },

    bulwark: {
      scoop: [0.3, 0.15], scoopAt: 0.7,
      ends: [-2.5, 2.5],
      wheels: [{ x: 0.885, z: 1.55, r: 0.365, w: 0.26, arch: 0.415, style: 'slab', n: 5, rim: 'dark', wall: 0.66 }, { x: 0.885, z: -1.4, r: 0.375, w: 0.31, arch: 0.425, style: 'slab', n: 5, rim: 'dark', wall: 0.66 }],
      bot: [[-2.5, 0.33], [-1.9, 0.25], [0, 0.21], [1.6, 0.21], [2.5, 0.25]],
      top: [[-2.5, 0.985], [-2.3, 1.0], [-1.9, 0.985], [-1.4, 0.98], [-0.75, 0.905], [0, 0.88], [0.8, 0.885], [1.55, 0.9], [2.2, 0.885], [2.5, 0.85]],
      W: [[-2.5, 0.965], [-2.1, 1.005], [-1.4, 1.03], [-0.65, 0.965], [0, 0.95], [0.75, 0.96], [1.55, 1.015], [2.2, 1.005], [2.5, 0.965]],
      crown: [[-2.5, 0.012], [-1.6, 0.03], [0.6, 0.04], [2, 0.045], [2.5, 0.02]],
      sec: [[0, 0.085], [0.14, 0.03], [0.4, 0.012], [0.6, 0], [0.655, 0.004], [0.72, 0.03], [0.9, 0.042], [1, 0.075]],
      nose: [[0, 0.09], [0.2, 0.02], [0.42, 0.0], [0.5, 0.06], [0.88, 0.02], [0.95, 0.0], [1, 0.03]],
      tail: [[0, 0.14], [0.25, 0.03], [0.44, 0], [0.5, 0.02], [0.56, 0.06], [0.86, 0.045], [0.93, 0], [1, 0.0]],
      planF: [0.2, 3], planR: [0.14, 3.6], flare: 0.02, rows: [0.3, 0.6, 0.66, 0.72, 0.88, 0.95],
      cols: [0.25, 0.5, 0.9, 0.97], sillV: 0.13, sillMat: 'clad', split: 0.47, frontBumper: 1, rearBumper: 1,
      hood: [0.72, 2.4, 0.8], boot: [-2.36, -1.72, 0.8], door: [-0.72, 0.62],
      relief: (a, s) => 0.045 * smooth(0.46, 0.36, a) * smooth(0.62, 0.85, s) * smooth(2.45, 1.6, s) + 0.012 * smooth(-2.0, -2.45, s) * (1 - a * a),
      cab: {
        cowl: 0.64, head: -0.02, base: -1.68, tail: -0.86, sf: 0.14, sr: 0.1, bulge: 0.018, crown: 0.025, bowR: 0.01, bowF: 0.01, ag: 0.86,
        xb: [[0, 0.72], [0.35, 0.83], [1, 0.84]], xr: [[0, 0.56], [0.5, 0.64], [1, 0.62]], roof: [[0, 1.285], [0.5, 1.312], [1, 1.295]],
        win: [[0.3, 0.43, 'body'], [0.45, 0.965, 'doorL']], pillar: 'paint', aPillar: 'gloss',
      },
      extra(B, L, K) {
        const { rear, front, side, top } = L.S;
        // Tail: three slats a side, each shorter than the one above, in a deep black panel under the lid.
        B.strip(rear, [[0, 0.51, 0.9], [0.93, 0.52, 0.9], [0.965, 0.55, 0.87]], 0.004, 'gloss');
        [[0.24, 0.79, 0.87], [0.4, 0.67, 0.75], [0.56, 0.55, 0.63]].forEach(([a, v0, v1]) => B.strip(rear, [[a, v0, v1], [0.945, v0, v1]], 0.022, 'tail', 'body', { edge: 'ruby' }));
        B.strip(rear, [[0, 0.57, 0.72], [0.18, 0.57, 0.72]], 0.012, 'plate');
        B.strip(rear, [[0, 0.33, 0.45], [0.9, 0.33, 0.45], [0.99, 0.35, 0.45]], 0.03, 'dark', 'rearBumper');
        B.strip(rear, [[0, 0.03, 0.27], [0.5, 0.03, 0.27], [0.58, 0.06, 0.24]], 0.008, 'clad', 'rearBumper');
        for (const x of [0.62, 0.75]) pipe(B, x, 0.42, -2.52, 0.058, 'rearBumper', 0.25, 'chrome');
        // Slatted blind over the rear glass
        for (let i = 0; i < 5; i++) {
          const v = 0.12 + i * 0.165, p0 = K.at(0, v, 0), p1 = K.at(0.86, v, 0);
          B.box(0, p1[0], p0[1] + 0.005, p0[1] + 0.025, p0[2] - 0.1, p0[2] + 0.02, 'gloss', 'body', { c: 0.006, n: [2, 1, 1], f: q => [q[0], q[1] - 0.02 * (q[0] / p1[0]) ** 2, q[2] + (p1[2] - p0[2]) * (q[0] / p1[0]) ** 2.4] });
        }

        // Face: full-width dark mouth, the tail's stepped slats again in white, heavy bar below.
        B.strip(front, [[0, 0.5, 0.88], [0.9, 0.5, 0.88], [0.965, 0.55, 0.84]], 0.003, 'gloss');
        B.strip(front, [[0, 0.67, 0.71], [0.6, 0.67, 0.71]], 0.02, 'dark');
        for (const a of [0.1, 0.3, 0.5]) B.strip(front, [[a, 0.54, 0.84], [a + 0.02, 0.54, 0.84]], 0.012, 'dark');
        [[0.62, 0.76, 0.845], [0.72, 0.65, 0.735], [0.82, 0.54, 0.625]].forEach(([a, v0, v1]) => B.strip(front, [[a, v0, v1], [0.945, v0, v1]], 0.02, 'head', 'body', { edge: 'dark' }));
        B.strip(front, [[0, 0.3, 0.45], [0.9, 0.3, 0.45], [0.99, 0.32, 0.45]], 0.035, 'dark', 'frontBumper');
        B.strip(front, [[0, 0.05, 0.26], [0.5, 0.05, 0.26], [0.6, 0.08, 0.22]], 0.004, 'mesh', 'frontBumper', { edge: 'gloss' });
        B.strip(front, [[0, 0, 0.04], [0.97, 0, 0.05]], 0.03, 'clad', 'frontBumper');
        // Bonnet scoop
        B.wearing('hood0', () => {
        B.box(0, 0.24, 0.985, 1.06, 0.92, 1.38, 'paint', 'hood', { c: 0.02, n: [1, 1, 2], f: q => [q[0] * lerp(0.75, 1, smooth(0.92, 1.38, q[2])), q[2] < 1.0 && q[1] > 1.02 ? q[1] - 0.05 : q[1], q[2]] });
        B.box(0, 0.205, 0.995, 1.045, 1.36, 1.39, 'gap', 'hood', { c: 0 });
        });
        B.strip(side, [[1.0, 0.36, 0.42], [1.09, 0.36, 0.42]], 0.006, 'mesh');
        B.strip(side, [[0.99, 0.46, 0.52], [1.08, 0.46, 0.52]], 0.006, 'mesh');
        handle(B, side, -0.5, 0.82, 'chrome');
        mirrorArm(B, K, 'paint');
        engine(B, 1.0, 1.9, 0.82, 0.32);
        B.lathe([[0, 0.3, 'rubber'], [0.14, 0.3, 'rubber'], [0.14, 0.18, 'steel'], [0.1, 0, 'steel']], [0.35, 0.7, -2.05], 'y', 10);
      },
    },

    drayman: {
      wingOn: 'bed', archMat: 'clad', scoop: [0.32, 0.12], bedTone: 0.33,
      ends: [-0.62, 2.6],
      wheels: [{ x: 0.89, z: 1.62, r: 0.42, w: 0.29, arch: 0.48, style: 'slab', n: 8, rim: 'dark', wall: 0.62 }, { x: 0.89, z: -1.5, r: 0.42, w: 0.31, style: 'slab', n: 8, rim: 'dark', wall: 0.62 }],
      bot: [[-0.62, 0.42], [1, 0.4], [2.6, 0.45]],
      top: [[-0.62, 1.16], [0.4, 1.15], [1.1, 1.15], [1.62, 1.15], [2.2, 1.12], [2.6, 1.05]],
      W: [[-0.62, 0.965], [0.5, 0.965], [1.1, 0.975], [1.62, 1.0], [2.2, 0.985], [2.6, 0.93]],
      crown: [[-0.62, 0.02], [1, 0.05], [2.2, 0.06], [2.6, 0.04]],
      sec: [[0, 0.05], [0.12, 0.02], [0.35, 0.006], [0.62, 0], [0.68, 0.02], [0.86, 0.03], [1, 0.075]],
      nose: [[0, 0.06], [0.2, 0.0], [0.4, 0.0], [0.45, 0.05], [0.88, 0.05], [0.95, 0.03], [1, 0.07]],
      tail: 0, planF: [0.2, 3], planR: [0.05, 6], flare: 0.03, lip: [0.085, 0.045, 'clad'], rows: [0.36, 0.62, 0.69, 0.86, 0.95],
      cols: [0.3, 0.6, 0.92], sillV: 0.13, sillMat: 'clad', split: 0.43, frontBumper: 1,
      hood: [1.02, 2.46, 0.8], door: [-0.42, 0.92],
      relief: (a, s) => 0.05 * smooth(0.62, 0.52, a) * smooth(0.95, 1.2, s) * smooth(2.6, 2.3, s),
      cab: {
        cowl: 0.94, head: 0.42, base: -0.6, tail: -0.5, sf: 0.12, sr: 0.03, bulge: 0.012, crown: 0.03, ag: 0.86,
        xb: [[0, 0.86], [1, 0.865]], xr: [[0, 0.71], [0.5, 0.73], [1, 0.71]], roof: [[0, 1.69], [0.5, 1.72], [1, 1.7]],
        win: [[0.13, 0.95, 'doorL']], pillar: 'paint', aPillar: 'gloss', rg1: 0.8,
      },
      extra(B, L, K) {
        const { front, side } = L.S;
        // Chassis under the deck
        B.box(0.36, 0.48, 0.5, 0.68, -2.42, -0.5, 'frame', 'body', { c: 0.01, n: [1, 1, 3] });
        for (const z of [-0.9, -1.95]) B.box(0, 0.4, 0.52, 0.64, z, z + 0.1, 'frame', 'body', { c: 0.01 });
        B.lathe([[0, 0.07, 'dark'], [0.76, 0.07, 'dark']], [0, 0.42, -1.5], 'x', 8);
        B.box(0.0, 0.17, 0.28, 0.56, -1.66, -1.34, 'engine', 'body', { c: 0.05 });
        B.box(0.52, 0.86, 0.42, 0.74, -1.0, -0.66, 'steel', 'body', { c: 0.04 });
        // Mudguards: a flat-topped arch over each rear wheel
        const mg = [[-2.12, 0.62], [-2.04, 0.84], [-1.86, 0.925], [-1.14, 0.925], [-0.98, 0.84], [-0.92, 0.62]];
        for (let i = 0; i < mg.length - 1; i++) {
          const [z0, y0] = mg[i], [z1, y1] = mg[i + 1], n = [0, z1 - z0, y0 - y1], up = 0.02;
          B.face([0.72, y0, z0], [1.065, y0, z0], [1.065, y1, z1], [0.72, y1, z1], n, 'clad');
          B.face([0.72, y0 - up, z0], [1.065, y0 - up, z0], [1.065, y1 - up, z1], [0.72, y1 - up, z1], n.map(q => -q), 'clad');
          B.face([1.065, y0, z0], [1.065, y0 - 0.05, z0], [1.065, y1 - 0.05, z1], [1.065, y1, z1], [1, 0, 0], 'clad');
        }
        // The deck: timber floor, steel drop sides with stakes, tailboard
        const n = [3, 1, 6];
        B.box(0, 1.05, 0.94, 1.02, -2.52, -0.68, 'dark', 'bed', { c: 0.012, n });
        B.box(0, 1.0, 1.015, 1.035, -2.46, -0.72, 'timber', 'bed', { c: 0, n: [4, 1, 3] });
        B.box(1.03, 1.075, 0.985, 1.32, -2.5, -0.7, 'paint', 'bed', { c: 0.012, n: [1, 2, 7] });
        B.box(1.055, 1.08, 1.13, 1.175, -2.5, -0.7, 'paintDk', 'bed', { c: 0.006, n: [1, 1, 6] });
        for (const z of [-2.46, -1.88, -1.3, -0.74]) B.box(1.04, 1.085, 0.95, 1.38, z - 0.03, z + 0.03, 'clad', 'bed', { c: 0.008 });
        B.box(0, 1.03, 0.985, 1.32, -2.545, -2.5, 'paint', 'bed', { c: 0.012, n: [5, 2, 1] });
        for (const v of [1.06, 1.15, 1.24]) B.box(0, 0.93, v - 0.012, v + 0.012, -2.56, -2.54, 'paintDk', 'bed', { c: 0.005, n: [3, 1, 1] });
        for (const x of [0.34, 0.96]) B.box(x, x + 0.05, 1.0, 1.345, -2.57, -2.5, 'clad', 'bed', { c: 0.008 });
        // Headboard rack behind the cab with work lamps
        B.box(0.82, 0.9, 1.0, 1.77, -0.76, -0.68, 'clad', 'body', { c: 0.015 });
        B.box(0, 0.9, 1.7, 1.775, -0.76, -0.68, 'clad', 'body', { c: 0.015, n: [3, 1, 1] });
        for (const x of [0.18, 0.42, 0.62]) B.box(x, x + 0.025, 1.0, 1.71, -0.735, -0.71, 'clad', 'body', { c: 0.004 });
        // Two upright stacks
        B.lathe([[0, 0.05, 'steel'], [0.12, 0.062, 'dark'], [0.62, 0.062, 'chrome'], [0.64, 0.05, 'chrome'], [0.79, 0.05, 'chrome'], [0.79, 0.038, 'mesh'], [0.74, 0.036, 'pipe'], [0.74, 0, 'pipe']], [0.985, 0.98, -0.62], 'y', 12);
        // Tail: a girder with two round lamps sunk in each end
        B.box(0, 1.06, 0.6, 0.86, -2.6, -2.46, 'clad', 'rearBumper', { c: 0.025, n: [5, 1, 1] });
        for (const x of [0.62, 0.87]) round(B, x, 0.73, -2.598, 0.088, -1, 'tail', 'rearBumper', 'steel', 20);
        B.box(0, 0.24, 0.68, 0.79, -2.612, -2.59, 'plate', 'rearBumper', { c: 0.004 });
        B.box(0, 0.1, 0.5, 0.64, -2.64, -2.4, 'dark', 'rearBumper', { c: 0.02 });
        B.box(0.72, 1.02, 0.3, 0.6, -2.3, -2.27, 'rubber', 'body', { c: 0.004 });
        // Face: slab of slots between square lamps, and the ram bar that earns the name
        B.strip(front, [[0, 0.47, 0.86], [0.92, 0.47, 0.86], [0.97, 0.5, 0.83]], 0.004, 'gloss');
        for (let i = 0; i < 5; i++) { const a = 0.05 + i * 0.115; B.strip(front, [[a, 0.5, 0.83], [a + 0.07, 0.5, 0.83]], 0.03, 'paint', 'body', { edge: 'paintDk' }); }
        B.strip(front, [[0.66, 0.53, 0.8], [0.9, 0.53, 0.8]], 0.016, 'head', 'body', { edge: 'dark' });
        B.strip(front, [[0.66, 0.655, 0.675], [0.9, 0.655, 0.675]], 0.024, 'gloss');
        B.box(0, 0.98, 0.52, 0.76, 2.5, 2.64, 'clad', 'frontBumper', { c: 0.03, n: [5, 1, 1], f: q => [q[0], q[1], q[2] - smooth(0.65, 1, q[0]) * 0.16] });
        B.box(0.4, 0.46, 0.7, 1.12, 2.55, 2.62, 'clad', 'frontBumper', { c: 0.014 });
        B.box(0, 0.46, 1.06, 1.12, 2.55, 2.62, 'clad', 'frontBumper', { c: 0.014, n: [2, 1, 1] });
        B.box(0.12, 0.2, 0.42, 0.54, 2.52, 2.62, 'amber', 'frontBumper', { c: 0.01 });
        B.box(0.72, 0.99, 0.34, 0.4, -0.3, 0.98, 'clad', 'body', { c: 0.014, n: [1, 1, 2] });
        for (const x of [0.12, 0.36]) round(B, x, 1.755, 0.42, 0.05, 1, 'amber', 'body', 'clad', 10);
        handle(B, side, -0.2, 0.82);
        mirrorArm(B, K, 'clad', 1.25);
        engine(B, 1.2, 2.1, 1.02, 0.34);
      },
    },

    solenne: {
      own: ['wing3'], scoop: [0.22, 0.075],
      ends: [-2.25, 2.25],
      wheels: [{ x: 0.87, z: 1.34, r: 0.33, w: 0.25, arch: 0.362, style: 'blade', n: 7, rim: 'bronze', wall: 0.76 }, { x: 0.86, z: -1.28, r: 0.355, w: 0.31, arch: 0.395, style: 'blade', n: 7, rim: 'bronze', wall: 0.76 }],
      bot: [[-2.25, 0.3], [-1.8, 0.2], [-1, 0.13], [1.5, 0.12], [2.25, 0.14]],
      top: [[-2.25, 0.87], [-1.9, 0.875], [-1.3, 0.87], [-0.7, 0.8], [0, 0.725], [0.8, 0.71], [1.34, 0.755], [1.85, 0.62], [2.25, 0.42]],
      W: [[-2.25, 0.96], [-1.8, 1.0], [-1.28, 1.015], [-0.55, 0.955], [0.2, 0.915], [0.8, 0.925], [1.34, 0.985], [1.85, 0.965], [2.25, 0.86]],
      crown: [[-2.25, 0], [-1, 0.02], [0.6, 0], [1.34, -0.07], [2, -0.01], [2.25, 0.02]],
      sec: [[0, 0.06], [0.12, 0.015], [0.3, 0.03], [0.5, 0.012], [0.64, 0], [0.72, 0.012], [0.9, 0.05], [1, 0.1]],
      nose: [[0, 0.02], [0.2, 0], [0.5, 0.06], [1, 0.3]],
      tail: [[0, 0.26], [0.3, 0.1], [0.36, 0.05], [0.42, 0.06], [0.82, 0.05], [0.9, 0.0], [1, 0.0]],
      planF: [0.5, 2], planR: [0.16, 3.4], flare: 0.015, rows: [0.24, 0.5, 0.66, 0.78, 0.88, 0.95],
      cols: [0.25, 0.5, 0.9, 0.97], sillV: 0.12, sillMat: 'gloss', split: 0.36, frontBumper: 1, rearBumper: 1,
      hood: [1.26, 2.0, 0.6], boot: [-2.12, -1.68, 0.7], door: [-0.4, 0.98],
      topMat: (a, s) => (s < -1.74 && a < 0.7 ? 'gloss' : null),
      cab: {
        cowl: 1.2, head: 0.28, base: -1.66, tail: -0.36, sf: 0.32, sr: 0.1, bulge: 0.025, crown: 0.035, bowR: 0.03, bowF: 0.03, ag: 0.88,
        xb: [[0, 0.56], [0.35, 0.7], [0.6, 0.78], [1, 0.72]], xr: [[0, 0.46], [0.5, 0.51], [1, 0.47]], roof: [[0, 1.03], [0.5, 1.062], [1, 1.035]],
        win: [[0.44, 0.96, 'doorL']], pillar: 'paint', aPillar: 'gloss', rearPart: 'body', back: -0.55,
      },
      extra(B, L, K) {
        const { rear, front, side, top } = L.S, R = K.S.rear;
        // Tail: open black mesh from side to side with a bent arrow of light pointing out at each corner.
        B.strip(rear, [[0, 0.39, 0.86], [0.93, 0.41, 0.86], [0.98, 0.5, 0.82]], 0.004, 'mesh', 'body', { edge: 'gloss' });
        for (const v of [0.47, 0.78]) B.strip(rear, [[0, v, v + 0.02], [0.44, v, v + 0.02]], 0.012, 'gloss');
        B.strip(rear, [[0.5, 0.79, 0.835], [0.72, 0.755, 0.82], [0.95, 0.6, 0.69]], 0.024, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0.62, 0.44, 0.48], [0.8, 0.5, 0.56], [0.95, 0.6, 0.69]], 0.024, 'tail', 'body', { edge: 'ruby' });
        for (const x of [0.085, 0.215]) pipe(B, x, 0.66, -2.27, 0.056, 'body', 0.22, 'bronze', 16);
        B.strip(rear, [[0, 0.2, 0.33], [0.27, 0.2, 0.33]], 0.02, 'plate', 'rearBumper');
        B.strip(rear, [[0, 0.02, 0.34], [0.86, 0.02, 0.32]], 0.006, 'clad', 'rearBumper');
        for (const x of [0.32, 0.5, 0.68]) B.box(x, x + 0.014, 0.225, 0.42, -2.2, -1.86, 'gloss', 'rearBumper', { c: 0.003 });
        // Wing on two swan-neck posts
        B.wearing('wing3', () => {
        const bend = q => [q[0], q[1] + (q[2] + 2.1) * -0.12 + 0.02 * q[0] * q[0], q[2] + q[0] * q[0] * 0.09];
        B.box(0, 0.86, 1.045, 1.075, -2.28, -2.02, 'second', 'wing', { c: 0.012, n: [5, 1, 1], f: bend });
        B.box(0.855, 0.87, 1.0, 1.1, -2.23, -1.95, 'gloss', 'wing', { c: 0.004 });
        B.box(0.44, 0.46, 0.86, 1.06, -2.12, -1.98, 'gloss', 'wing', { c: 0.004, f: q => [q[0], q[1], q[2] + (q[1] - 0.86) * -0.25] });
        });
        // Slats stepping down over the engine
        for (let i = 0; i < 5; i++) {
          const v = 0.1 + i * 0.15, p0 = K.at(0, v, 0), p1 = K.at(0.8, v, 0);
          B.box(0, p1[0], p0[1] + 0.004, p0[1] + 0.02, p0[2] - 0.17, p0[2] + 0.01, 'gloss', 'body', { c: 0.005, n: [2, 1, 1], f: q => [q[0], q[1] - 0.02 * (q[0] / p1[0]) ** 2, q[2]] });
        }
        // Shoulder intake behind the door
        B.strip(side, [[-0.8, 0.5, 0.86], [-0.6, 0.46, 0.84], [-0.44, 0.58, 0.68]], 0.006, 'gap', 'body', { edge: 'gloss' });
        B.strip(side, [[-0.82, 0.02, 0.1], [0.9, 0.02, 0.1]], 0.03, 'gloss');
        // Face: narrow slits, wide splitter
        B.strip(front, [[0.5, 0.66, 0.72], [0.72, 0.68, 0.8], [0.93, 0.74, 0.92]], 0.005, 'gloss');
        B.strip(front, [[0.55, 0.68, 0.71], [0.74, 0.71, 0.76], [0.92, 0.79, 0.87]], 0.014, 'head', 'body', { edge: 'lens' });
        B.strip(front, [[0, 0.1, 0.3], [0.4, 0.1, 0.32], [0.86, 0.12, 0.46]], 0.004, 'mesh', 'frontBumper', { edge: 'gloss' });
        for (const a of [0.42, 0.66]) B.strip(front, [[a, 0.08, 0.36], [a + 0.025, 0.08, 0.37]], 0.03, 'gloss', 'frontBumper');
        B.strip(front, [[0, 0, 0.06], [0.98, 0, 0.06]], 0.045, 'gloss', 'frontBumper');
        B.strip(top, [[0.12, 1.52, 1.68], [0.5, 1.6, 1.8]], 0.004, 'gap', 'hood', { edge: 'gloss' });
        mirrorArm(B, K, 'gloss', 0.95);
        B.box(0, 0.5, 0.42, 0.55, 1.35, 1.75, 'seat', 'body', { c: 0.03 });
        engine(B, -2.0, -1.72, 0.84, 0.3);
      },
    },

    // Sports saloon: upright, square-shouldered, short tail. Its mark is a hollow picture frame of light at every corner.
    pellam: {
      scoop: [0.26, 0.075], markZ: 0.42,
      ends: [-2.4, 2.4],
      wheels: [{ x: 0.825, z: 1.5, r: 0.35, w: 0.25, arch: 0.395, n: 10, rim: 'alloy', wall: 0.74 }, { x: 0.825, z: -1.36, r: 0.355, w: 0.28, arch: 0.4, n: 10, rim: 'alloy', wall: 0.74 }],
      bot: [[-2.4, 0.32], [-1.9, 0.23], [-0.9, 0.18], [1, 0.17], [2, 0.18], [2.4, 0.21]],
      top: [[-2.4, 0.985], [-2.15, 1.005], [-1.7, 1.0], [-1.2, 0.985], [-0.4, 0.945], [0.5, 0.92], [1.5, 0.895], [2.05, 0.85], [2.4, 0.765]],
      W: [[-2.4, 0.905], [-1.95, 0.95], [-1.36, 0.968], [-0.5, 0.94], [0.5, 0.94], [1.5, 0.962], [2.05, 0.945], [2.4, 0.87]],
      crown: [[-2.4, 0.012], [-1.5, 0.03], [1, 0.05], [2, 0.055], [2.4, 0.03]],
      sec: [[0, 0.07], [0.1, 0.03], [0.32, 0.018], [0.5, 0.008], [0.7, 0], [0.735, 0.004], [0.79, 0.03], [0.93, 0.045], [1, 0.085]],
      nose: [[0, 0.07], [0.16, 0], [0.42, 0.01], [0.56, 0.03], [0.9, 0.035], [1, 0.1]],
      tail: [[0, 0.17], [0.24, 0.03], [0.42, 0], [0.55, 0.012], [0.62, 0.045], [0.9, 0.05], [0.96, 0.01], [1, 0]],
      planF: [0.3, 2.5], planR: [0.2, 3], flare: 0.02, rows: [0.27, 0.6, 0.7, 0.735, 0.79, 0.93],
      cols: [0.25, 0.5, 0.9, 0.97], sillV: 0.1, sillMat: 'clad', split: 0.52, frontBumper: 1, rearBumper: 1,
      hood: [1.1, 2.24, 0.78], boot: [-2.28, -1.8, 0.78], door: [-1.0, 0.94],
      relief: (a, s) => 0.024 * (smooth(0.7, 0.62, a) - 0.6 * smooth(0.44, 0.3, a)) * smooth(1.0, 1.3, s) * smooth(2.35, 1.9, s),
      cab: {
        cowl: 1.02, head: 0.24, base: -1.78, tail: -1.0, sf: 0.17, sr: 0.11, bulge: 0.02, crown: 0.032, bowR: 0.03, bowF: 0.012, ag: 0.86,
        xb: [[0, 0.68], [0.3, 0.79], [0.6, 0.815], [1, 0.8]], xr: [[0, 0.54], [0.5, 0.6], [1, 0.575]], roof: [[0, 1.355], [0.5, 1.388], [1, 1.36]],
        win: [[0.2, 0.3, 'body'], [0.318, 0.575, 'doorL'], [0.595, 0.965, 'doorL']], pillar: 'paint', aPillar: 'gloss',
      },
      extra(B, L, K) {
        const { rear, front, side } = L.S, box = (S, a0, a1, v0, v1, t, m, o) => {
          B.strip(S, [[a0, v1 - t, v1], [a1, v1 - t, v1]], 0.016, m, 'body', o); B.strip(S, [[a0, v0, v0 + t], [a1, v0, v0 + t]], 0.016, m, 'body', o);
          B.strip(S, [[a0, v0 + t, v1 - t], [a0 + t * 0.62, v0 + t, v1 - t]], 0.016, m, 'body', o); B.strip(S, [[a1 - t * 0.62, v0 + t, v1 - t], [a1, v0 + t, v1 - t]], 0.016, m, 'body', o);
        };
        B.strip(rear, [[0.5, 0.6, 0.93], [0.93, 0.6, 0.93], [0.975, 0.63, 0.9]], 0.004, 'gloss');
        box(rear, 0.53, 0.94, 0.63, 0.9, 0.055, 'tail', { edge: 'ruby' });
        B.strip(rear, [[0.62, 0.745, 0.785], [0.86, 0.745, 0.785]], 0.012, 'ruby');
        B.strip(rear, [[0, 0.86, 0.885], [0.5, 0.86, 0.885]], 0.014, 'chrome');
        B.strip(rear, [[0, 0.64, 0.8], [0.29, 0.64, 0.8]], 0.01, 'plate');
        B.strip(rear, [[0, 0.02, 0.26], [0.66, 0.02, 0.26], [0.84, 0.06, 0.22]], 0.008, 'clad', 'rearBumper');
        for (const x of [0.5, 0.63]) pipe(B, x, 0.365, -2.385, 0.05, 'rearBumper', 0.2, 'steel');
        // Face: a wide, shallow grille of upright bars between the two frames
        B.strip(front, [[0, 0.56, 0.9], [0.92, 0.57, 0.9], [0.975, 0.6, 0.87]], 0.003, 'gloss');
        for (let i = 0; i < 6; i++) { const a = 0.035 + i * 0.075; B.strip(front, [[a, 0.6, 0.86], [a + 0.03, 0.6, 0.86]], 0.018, 'dark'); }
        B.strip(front, [[0, 0.868, 0.895], [0.5, 0.868, 0.895]], 0.022, 'chrome');
        box(front, 0.55, 0.94, 0.6, 0.875, 0.05, 'head', { edge: 'dark' });
        const e = L.S.front.at(0.745, 0.738); round(B, e[0], e[1], e[2] + 0.008, 0.038, 1, 'head', 'body', 'dark', 12);
        B.strip(front, [[0, 0.13, 0.4], [0.5, 0.13, 0.4], [0.58, 0.18, 0.36]], 0.004, 'mesh', 'frontBumper', { edge: 'gloss' });
        B.strip(front, [[0.7, 0.14, 0.42], [0.92, 0.18, 0.42]], 0.004, 'mesh', 'frontBumper', { edge: 'gloss' });
        B.strip(front, [[0, 0, 0.055], [0.97, 0, 0.06]], 0.028, 'clad', 'frontBumper');
        B.strip(side, [[-0.8, 0.02, 0.09], [0.96, 0.02, 0.09]], 0.022, 'clad');
        B.strip(side, [[-0.105, 0.11, 1], [-0.092, 0.11, 1]], 0.002, 'gap', 'doorL');
        B.strip(K.S.side, [[0.19, 0.045, 0.075], [0.97, 0.045, 0.075]], 0.008, 'chrome', 'body');
        for (const s of [0.08, -0.8]) handle(B, side, s, 0.86, 'chrome');
        mirrorArm(B, K, 'paint');
        engine(B, 1.2, 1.95, 0.82, 0.3);
      },
    },

    // Rally estate: tall on its springs, square arches, long roof with rails. Tail lamps are three stacked blocks up each pillar.
    fennick: {
      wingOn: 'roof', biplane: true, archMat: 'clad', scoop: [0.3, 0.085], markZ: 0.4,
      ends: [-2.35, 2.35],
      wheels: [{ x: 0.81, z: 1.42, r: 0.355, w: 0.24, arch: 0.42, style: 'twin', n: 6, rim: 'white', wall: 0.68 }, { x: 0.81, z: -1.38, r: 0.355, w: 0.24, arch: 0.42, style: 'twin', n: 6, rim: 'white', wall: 0.68 }],
      bot: [[-2.35, 0.36], [-1.9, 0.28], [0, 0.25], [1.8, 0.25], [2.35, 0.32]],
      top: [[-2.35, 0.985], [-1.4, 1.0], [-0.4, 0.97], [0.8, 0.945], [1.42, 0.925], [2.0, 0.88], [2.35, 0.8]],
      W: [[-2.35, 0.885], [-1.95, 0.925], [-1.38, 0.945], [-0.5, 0.9], [0.5, 0.9], [1.42, 0.94], [2.0, 0.925], [2.35, 0.85]],
      crown: [[-2.35, 0], [0.9, 0.045], [1.8, 0.05], [2.35, 0.03]],
      sec: [[0, 0.055], [0.12, 0.02], [0.4, 0.008], [0.6, 0], [0.66, 0.016], [0.88, 0.026], [1, 0.07]],
      nose: [[0, 0.1], [0.2, 0.01], [0.42, 0], [0.52, 0.03], [0.88, 0.04], [1, 0.11]],
      tail: [[0, 0.16], [0.24, 0.02], [0.42, 0], [0.52, 0.03], [0.6, 0.055], [1, 0.08]],
      planF: [0.28, 2.6], planR: [0.16, 3.2], flare: 0.022, lip: [0.062, 0.028, 'clad'], rows: [0.3, 0.6, 0.67, 0.88, 0.95],
      cols: [0.25, 0.5, 0.9, 0.97], sillV: 0.15, sillMat: 'clad', split: 0.5, frontBumper: 1, rearBumper: 1,
      hood: [1.08, 2.2, 0.8], door: [-0.96, 0.9],
      relief: (a, s) => 0.032 * smooth(0.5, 0.4, a) * smooth(1.0, 1.25, s) * smooth(2.3, 1.8, s),
      cab: {
        cowl: 1.0, head: 0.36, base: -2.25, tail: -1.8, sf: 0.15, sr: 0.09, bulge: 0.018, crown: 0.026, bowR: 0.02, bowF: 0.01, ag: 0.82,
        xb: [[0, 0.74], [0.35, 0.8], [1, 0.79]], xr: [[0, 0.61], [0.5, 0.64], [1, 0.605]], roof: [[0, 1.365], [0.5, 1.405], [1, 1.385]],
        win: [[0.08, 0.36, 'body'], [0.38, 0.6, 'doorL'], [0.62, 0.965, 'doorL']], pillar: 'gloss', aPillar: 'gloss', rearPart: 'boot',
      },
      extra(B, L, K) {
        const { rear, front, side, top } = L.S, R = K.S.rear;
        B.strip(rear, [[0.77, 0.6, 1], [0.98, 0.62, 1]], 0.005, 'gloss'); B.strip(R, [[0.835, 0, 0.92], [1, 0, 0.9]], 0.005, 'gloss', 'boot');
        B.strip(rear, [[0.8, 0.64, 0.79], [0.955, 0.65, 0.79]], 0.022, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0.8, 0.83, 0.98], [0.955, 0.83, 0.98]], 0.022, 'tail', 'body', { edge: 'ruby' });
        B.strip(R, [[0.86, 0.1, 0.36], [0.975, 0.1, 0.36]], 0.022, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0, 0.57, 0.585], [0.76, 0.57, 0.585]], 0.003, 'gap', 'boot');
        B.strip(rear, [[0, 0.68, 0.86], [0.3, 0.68, 0.86]], 0.01, 'plate', 'boot');
        B.strip(rear, [[0, 0.9, 0.93], [0.74, 0.9, 0.93]], 0.012, 'clad', 'boot');
        B.strip(rear, [[0, 0.02, 0.3], [0.7, 0.02, 0.3], [0.96, 0.04, 0.26]], 0.014, 'clad', 'rearBumper');
        B.strip(rear, [[0.3, 0.05, 0.2], [0.34, 0.05, 0.2]], 0.03, 'steel', 'rearBumper');
        pipe(B, 0.58, 0.36, -2.36, 0.062, 'rearBumper', 0.22, 'steel'); pipe(B, 0.44, 0.36, -2.36, 0.062, 'rearBumper', 0.22, 'steel');
        // Roof rails, and mud flaps hanging behind the wheels
        for (const [z0, z1] of [[-1.72, 0.1]]) { const at = Array.from({ length: 7 }, (_, i) => { const q = lerp(0.07, 0.86, i / 6), p = K.at(0.86, 1, q), k = i === 0 || i === 6 ? 0.004 : 0.05; return [[-0.016, 0], [0.016, 0], [0.012, 0.024], [-0.012, 0.024]].map(([x, y]) => [p[0] + x, p[1] + k + y, p[2]]); }); B.sweep(at, 'clad', 'rack'); }
        for (const q of [0.3, 0.62]) { const p = K.at(0.86, 1, q); B.box(p[0] - 0.012, p[0] + 0.012, p[1] - 0.02, p[1] + 0.055, p[2] - 0.03, p[2] + 0.03, 'clad', 'rack', { c: 0 }); }
        for (const z of [0.96, -1.85]) B.box(0.66, 0.92, 0.14, 0.4, z, z + 0.012, 'band', 'body', { c: 0 });
        // Face: one square lamp and one slim one each side of a body-coloured bar, and two big lamps on the bumper
        B.strip(front, [[0, 0.6, 0.88], [0.52, 0.6, 0.88]], 0.003, 'mesh', 'body', { edge: 'gloss' });
        for (const v of [0.68, 0.78]) B.strip(front, [[0, v, v + 0.022], [0.5, v, v + 0.022]], 0.014, 'trim');
        B.strip(front, [[0.55, 0.58, 0.9], [0.93, 0.58, 0.9], [0.985, 0.62, 0.86]], 0.004, 'gloss');
        B.strip(front, [[0.58, 0.62, 0.86], [0.76, 0.62, 0.86]], 0.016, 'head', 'body', { edge: 'dark' });
        B.strip(front, [[0.8, 0.76, 0.86], [0.95, 0.76, 0.86]], 0.016, 'head', 'body', { edge: 'dark' });
        B.strip(front, [[0.8, 0.63, 0.71], [0.95, 0.64, 0.71]], 0.012, 'amber', 'body', { edge: 'dark' });
        B.strip(front, [[0, 0.1, 0.4], [0.42, 0.1, 0.4], [0.48, 0.14, 0.36]], 0.004, 'mesh', 'frontBumper', { edge: 'clad' });
        for (const a of [0.66]) { const e = L.S.front.at(a, 0.27); round(B, e[0], e[1], e[2] + 0.03, 0.08, 1, 'head', 'frontBumper', 'clad', 14); }
        B.strip(front, [[0, 0, 0.09], [0.97, 0, 0.09]], 0.026, 'clad', 'frontBumper');
        B.strip(front, [[0, 0.02, 0.07], [0.44, 0.02, 0.07]], 0.036, 'steel', 'frontBumper');
        B.strip(side, [[-0.86, 0.02, 0.14], [0.94, 0.02, 0.14]], 0.022, 'clad');
        B.strip(side, [[-0.05, 0.16, 1], [-0.038, 0.16, 1]], 0.002, 'gap', 'doorL');
        B.wearing('hood0', () => B.strip(top, [[0, 1.34, 1.42], [0.24, 1.34, 1.42]], 0.02, 'gap', 'hood', { edge: 'paint' }));
        for (const s of [0.12, -0.78]) handle(B, side, s, 0.83);
        mirrorArm(B, K, 'gloss', 1.1);
        engine(B, 1.2, 1.9, 0.84, 0.28);
      },
    },

    // Open roadster: small, all curves, two fairings behind the seats and a low wind deflector instead of a windscreen.
    merrow: {
      scoop: [0.2, 0.065], markZ: 0.02,
      ends: [-2.05, 2.05],
      wheels: [{ x: 0.79, z: 1.3, r: 0.325, w: 0.22, arch: 0.362, style: 'net', rim: 'alloy', wall: 0.74 }, { x: 0.79, z: -1.2, r: 0.33, w: 0.25, arch: 0.368, style: 'net', rim: 'alloy', wall: 0.74 }],
      bot: [[-2.05, 0.29], [-1.6, 0.2], [-0.7, 0.15], [0.9, 0.15], [1.7, 0.16], [2.05, 0.22]],
      top: [[-2.05, 0.74], [-1.8, 0.815], [-1.2, 0.87], [-0.6, 0.81], [0, 0.755], [0.7, 0.765], [1.3, 0.785], [1.75, 0.68], [2.05, 0.52]],
      W: [[-2.05, 0.79], [-1.7, 0.885], [-1.2, 0.93], [-0.5, 0.87], [0.1, 0.85], [0.7, 0.87], [1.3, 0.92], [1.7, 0.89], [2.05, 0.76]],
      crown: [[-2.05, 0.03], [-1.2, 0.0], [0.6, 0.035], [1.3, 0.02], [2.05, 0.06]],
      sec: [[0, 0.09], [0.12, 0.035], [0.36, 0.01], [0.56, 0], [0.7, 0.006], [0.86, 0.036], [1, 0.11]],
      nose: [[0, 0.1], [0.2, 0.01], [0.42, 0], [0.62, 0.035], [0.84, 0.1], [1, 0.22]],
      tail: [[0, 0.2], [0.26, 0.04], [0.5, 0], [0.7, 0.012], [0.88, 0.05], [1, 0.14]],
      planF: [0.52, 2.05], planR: [0.4, 2.2], flare: 0.022, rows: [0.28, 0.56, 0.7, 0.84, 0.94],
      cols: [0.18, 0.62, 0.9, 0.97], sillV: 0.11, sillMat: 'clad', split: 0.46, frontBumper: 1, rearBumper: 1,
      hood: [0.92, 1.76, 0.68], boot: [-1.84, -1.42, 0.62], door: [-0.46, 0.62],
      // Fairings: a hump behind each seat, dying away toward the tail
      relief: (a, s) => 0.13 * smooth(0.27, 0.05, Math.abs(a - 0.44)) * smooth(-0.52, -0.66, s) * Math.pow(smooth(-1.86, -0.7, s), 1.2) + 0.03 * smooth(0.5, 0.2, Math.abs(a - 0.4)) * smooth(0.7, 0.9, s) * smooth(1.8, 1.2, s),
      cab: { open: [-0.6, 0.52], wide: 0.8, seatX: 0.36, hoop: 0.36 },
      extra(B, L) {
        const { rear, front, side, top } = L.S;
        // Deflector: a dark band of glass wrapped round the front of the cockpit, with a bright edge
        const at = (a, v) => { const s = 0.68 - 0.34 * Math.pow(a, 3), p = L.P(a * 0.88, 1, s); return [p[0] - v * 0.05 * a, p[1] - 0.01 + v * (0.2 - 0.06 * a * a), p[2] - v * 0.2]; };
        const as = [0, 0.2, 0.4, 0.6, 0.8, 1];
        B.grid(at, as, [0, 0.5, 1], 1, () => ['glass', 'body', 'front']); B.grid((a, v) => add(at(a, v), [0, 0, -0.012]), as, [0, 0.5, 1], -1, () => ['gloss', 'body']);
        B.sweep(as.map(a => { const p = at(a, 1); return [[0, 0.01], [-0.02, 0.004], [-0.018, -0.012], [0.006, -0.01]].map(([z, y]) => [p[0], p[1] + y, p[2] + z]); }), 'chrome');
        // Cockpit edge in leather
        for (const s of [1]) B.sweep([-0.6, -0.3, 0, 0.3].map(z => { const p = L.P(0.8, 1, z); return [[-0.03, -0.012], [-0.024, 0.016], [0.02, 0.018], [0.03, -0.012]].map(([x, y]) => [p[0] + x * s, p[1] + y, p[2]]); }), 'leather');
        // Tail: a ring of light each side, dark at its centre
        inset(B, rear, 0.7, 0.68, [[-0.05, 0.108, 'chrome'], [0.012, 0.104, 'chrome'], [0.014, 0.093, 'tail'], [0.026, 0.082, 'tail'], [0.014, 0.05, 'gloss'], [0.01, 0, 'gloss']], 22);
        B.strip(rear, [[0, 0.52, 0.68], [0.27, 0.52, 0.68]], 0.012, 'plate');
        B.strip(rear, [[0, 0.04, 0.28], [0.5, 0.04, 0.28], [0.62, 0.08, 0.24]], 0.008, 'clad', 'rearBumper');
        for (const x of [0.06, 0.17]) pipe(B, x, 0.33, -2.03, 0.046, 'rearBumper', 0.2, 'chrome');
        // Face: deep round lamps faired into the wings, and a small oval mouth
        inset(B, front, 0.76, 0.8, [[-0.05, 0.112, 'chrome'], [0.01, 0.106, 'chrome'], [0.012, 0.092, 'lens'], [0.008, 0.072, 'head'], [0.02, 0.04, 'head'], [0.024, 0, 'head']]);
        B.strip(front, [[0, 0.14, 0.42], [0.3, 0.15, 0.41], [0.44, 0.2, 0.36]], 0.004, 'mesh', 'frontBumper', { edge: 'chrome' });
        B.strip(front, [[0, 0.265, 0.295], [0.4, 0.265, 0.295]], 0.018, 'chrome', 'frontBumper');
        B.strip(front, [[0.66, 0.16, 0.3], [0.84, 0.18, 0.3]], 0.004, 'mesh', 'frontBumper', { edge: 'gloss' });
        B.strip(front, [[0, 0, 0.05], [0.97, 0, 0.06]], 0.02, 'clad', 'frontBumper');
        B.strip(side, [[0.68, 0.34, 0.6], [0.8, 0.3, 0.66]], 0.004, 'mesh', 'body', { edge: 'chrome' });
        B.strip(side, [[-0.76, 0.02, 0.1], [0.86, 0.02, 0.1]], 0.02, 'clad');
        B.wearing('hood0', () => B.strip(top, [[0.32, 1.12, 1.16], [0.56, 1.08, 1.12]], 0.005, 'mesh', 'hood'));
        B.lathe([[0, 0.05, 'chrome'], [0.014, 0.045, 'chrome'], [0.018, 0, 'chrome']], [0, L.P(0, 1, -1.3)[1] - 0.003, -1.3], 'y', 12);
        handle(B, side, -0.28, 0.84, 'chrome');
        mirrorArm(B, null, 'paint', 0.85, 0, L.P(0.97, 1, 0.42));
        engine(B, 1.0, 1.55, 0.7, 0.22);
      },
    },

    // Heavy SUV: a slab on big wheels, flat roof, spare on the back. Lamps are columns, front and rear.
    ostler: {
      wingOn: 'roof', archMat: 'clad', scoop: [0.36, 0.09], markZ: 0.42,
      ends: [-2.33, 2.5],
      wheels: [{ x: 0.89, z: 1.56, r: 0.43, w: 0.3, arch: 0.5, style: 'slab', n: 6, rim: 'dark', wall: 0.64 }, { x: 0.89, z: -1.42, r: 0.43, w: 0.3, arch: 0.5, style: 'slab', n: 6, rim: 'dark', wall: 0.64 }],
      bot: [[-2.33, 0.5], [-1.9, 0.42], [0, 0.39], [1.9, 0.4], [2.5, 0.5]],
      top: [[-2.33, 1.17], [-1, 1.19], [0.8, 1.18], [1.56, 1.17], [2.2, 1.15], [2.5, 1.1]],
      W: [[-2.33, 0.975], [-1.9, 1.0], [-1.42, 1.015], [0, 0.985], [1.56, 1.015], [2.2, 1.0], [2.5, 0.945]],
      crown: [[-2.33, 0], [1, 0.045], [2.2, 0.05], [2.5, 0.03]],
      sec: [[0, 0.05], [0.12, 0.018], [0.4, 0.004], [0.62, 0], [0.66, 0.018], [0.9, 0.03], [1, 0.07]],
      nose: [[0, 0.1], [0.18, 0.01], [0.4, 0], [0.46, 0.05], [0.9, 0.045], [1, 0.09]],
      tail: [[0, 0.1], [0.2, 0.01], [0.4, 0], [0.45, 0.045], [1, 0.05]],
      planF: [0.2, 3], planR: [0.12, 3.6], flare: 0.026, lip: [0.082, 0.04, 'clad'], rows: [0.32, 0.61, 0.67, 0.88, 0.95],
      cols: [0.28, 0.55, 0.9, 0.97], sillV: 0.15, sillMat: 'clad', split: 0.43, bumperMat: 'clad', frontBumper: 1, rearBumper: 1,
      hood: [1.16, 2.36, 0.82], door: [-0.86, 0.98],
      relief: (a, s) => 0.045 * (smooth(0.7, 0.6, a) - smooth(0.4, 0.3, a) * 0.7) * smooth(1.1, 1.3, s) * smooth(2.5, 2.2, s),
      cab: {
        cowl: 1.06, head: 0.66, base: -2.26, tail: -2.12, sf: 0.12, sr: 0.07, bulge: 0.012, crown: 0.022, bowF: 0.01, ag: 0.86,
        xb: [[0, 0.84], [0.4, 0.88], [1, 0.87]], xr: [[0, 0.74], [0.5, 0.76], [1, 0.73]], roof: [[0, 1.755], [0.5, 1.775], [1, 1.76]],
        win: [[0.06, 0.36, 'body'], [0.385, 0.6, 'doorL'], [0.625, 0.955, 'doorL']], pillar: 'paint', aPillar: 'gloss', rearPart: 'boot',
      },
      extra(B, L, K) {
        const { rear, front, side } = L.S;
        B.strip(rear, [[0.83, 0.47, 0.98], [0.965, 0.47, 0.98]], 0.006, 'gloss');
        B.strip(rear, [[0.86, 0.5, 0.95], [0.935, 0.5, 0.95]], 0.024, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0, 0.46, 0.475], [0.8, 0.46, 0.475]], 0.003, 'gap', 'boot');
        B.strip(rear, [[0.795, 0.47, 1], [0.803, 0.47, 1]], 0.003, 'gap', 'boot');
        B.box(0, 0.25, 0.53, 0.64, -2.455, -2.44, 'plate', 'rearBumper', { c: 0 });
        // Spare wheel on the tailgate, a third of it below the glass
        B.lathe([[-0.17, 0, 'dark'], [-0.17, 0.1, 'dark'], [-0.15, 0.2, 'dark'], [-0.158, 0.265, 'rubber'], [-0.17, 0.29, 'rubber'], [-0.165, 0.35, 'rubber'], [-0.13, 0.375, 'rubber'], [-0.03, 0.375, 'rubber'], [0.02, 0.33, 'rubber']], [0, 1.06, -2.33], 'z', 20, 'boot');
        for (let i = 0; i < 3; i++) { const g = i / 6 * TAU + 0.52, r = 0.13; B.box(Math.abs(Math.cos(g)) * r - 0.0, Math.abs(Math.cos(g)) * r + 0.016, 1.06 + Math.sin(g) * r - 0.012, 1.06 + Math.sin(g) * r + 0.012, -2.512, -2.49, 'steel', 'boot', { c: 0 }); }
        B.box(0, 0.98, 0.5, 0.66, -2.44, -2.3, 'clad', 'rearBumper', { c: 0.03, n: [4, 1, 1], f: q => [q[0], q[1], q[2] + smooth(0.7, 1, q[0]) * 0.1] });
        for (const x of [0.62]) B.box(x, x + 0.2, 0.55, 0.61, -2.45, -2.43, 'ruby', 'rearBumper', { c: 0 });
        pipe(B, 0.74, 0.42, -2.36, 0.06, 'rearBumper', 0.3, 'steel');
        // Roof rack: two rails and four bars
        for (const a of [0.84]) { const p = K.at(a, 1, 0.1), q = K.at(a, 1, 0.86); B.box(p[0] - 0.02, p[0] + 0.02, 1.8, 1.835, p[2], q[2], 'clad', 'rack', { c: 0, n: [1, 1, 4] }); for (let i = 0; i < 4; i++) { const z = lerp(p[2] + 0.1, q[2] - 0.1, i / 3); B.box(0, p[0], 1.8, 1.82, z - 0.022, z + 0.022, 'clad', 'rack', { c: 0, n: [2, 1, 1] }); B.box(p[0] - 0.02, p[0] + 0.02, 1.74, 1.81, z - 0.03, z + 0.03, 'clad', 'rack', { c: 0 }); } }
        // Face: a tall blank grille of three heavy slats between upright lamps
        B.strip(front, [[0, 0.47, 0.93], [0.92, 0.47, 0.93], [0.97, 0.5, 0.9]], 0.004, 'gloss');
        for (const v of [0.52, 0.655, 0.79]) B.strip(front, [[0, v, v + 0.085], [0.6, v, v + 0.085]], 0.034, 'paint', 'body', { edge: 'dark' });
        B.strip(front, [[0.7, 0.51, 0.89], [0.78, 0.51, 0.89]], 0.02, 'head', 'body', { edge: 'dark' });
        B.strip(front, [[0.83, 0.51, 0.89], [0.91, 0.51, 0.89]], 0.02, 'head', 'body', { edge: 'dark' });
        B.box(0, 0.94, 0.56, 0.78, 2.4, 2.545, 'clad', 'frontBumper', { c: 0.03, n: [5, 1, 1], f: q => [q[0], q[1], q[2] - smooth(0.6, 0.95, q[0]) * 0.14] });
        B.box(0, 0.5, 0.42, 0.6, 2.38, 2.5, 'steel', 'frontBumper', { c: 0.02, n: [2, 1, 1], f: q => [q[0], q[1], q[2] - (q[1] < 0.5 ? 0.14 : 0)] });
        { const e = [0.66, 0.67, 2.53]; round(B, e[0], e[1], e[2] - 0.01, 0.062, 1, 'lens', 'frontBumper', 'dark', 12); }
        for (const x of [0.3]) B.box(x, x + 0.05, 0.5, 0.6, 2.48, 2.552, 'band', 'frontBumper', { c: 0 });
        // Side steps, door line, handles
        B.box(0.86, 1.03, 0.36, 0.41, -0.86, 1.0, 'clad', 'skirtL', { c: 0.014, n: [1, 1, 3] });
        B.strip(side, [[-0.05, 0.16, 1], [-0.036, 0.16, 1]], 0.002, 'gap', 'doorL');
        B.strip(side, [[-0.82, 0.34, 0.42], [0.94, 0.34, 0.42]], 0.016, 'clad', 'doorL');
        for (const s of [0.16, -0.68]) handle(B, side, s, 0.84);
        mirrorArm(B, K, 'clad', 1.35);
        engine(B, 1.3, 2.1, 1.06, 0.34);
      },
    },

    // Grand tourer: endless bonnet, cabin over the back wheels, roof running down into a narrow rounded tail.
    isolde: {
      scoop: [0.24, 0.06], scoopAt: 0.7, markZ: -0.02, step: 0.21,
      ends: [-2.45, 2.45],
      wheels: [{ x: 0.865, z: 1.5, r: 0.36, w: 0.26, arch: 0.4, style: 'blade', n: 8, rim: 'alloy', wall: 0.76 }, { x: 0.865, z: -1.38, r: 0.37, w: 0.3, arch: 0.412, style: 'blade', n: 8, rim: 'alloy', wall: 0.76 }],
      bot: [[-2.45, 0.34], [-1.95, 0.22], [-1, 0.16], [1, 0.15], [2, 0.16], [2.45, 0.22]],
      top: [[-2.45, 0.76], [-2.15, 0.87], [-1.75, 0.94], [-1.35, 0.95], [-0.7, 0.875], [0, 0.835], [0.8, 0.835], [1.5, 0.845], [2.05, 0.745], [2.45, 0.6]],
      W: [[-2.45, 0.82], [-2, 0.95], [-1.38, 1.02], [-0.6, 0.94], [0.1, 0.915], [0.8, 0.935], [1.5, 0.995], [2, 0.96], [2.45, 0.8]],
      crown: [[-2.45, 0.03], [-1.6, 0.02], [0.5, 0.045], [1.5, 0.05], [2.45, 0.07]],
      sec: [[0, 0.085], [0.12, 0.04], [0.34, 0.03], [0.5, 0.012], [0.66, 0], [0.76, 0.012], [0.9, 0.045], [1, 0.115]],
      nose: [[0, 0.11], [0.18, 0.02], [0.42, 0], [0.62, 0.02], [0.84, 0.09], [1, 0.24]],
      tail: [[0, 0.24], [0.25, 0.06], [0.48, 0], [0.7, 0.012], [0.86, 0.045], [1, 0.12]],
      planF: [0.5, 2.1], planR: [0.4, 2.2], flare: 0.02, rows: [0.25, 0.5, 0.66, 0.76, 0.88, 0.95],
      cols: [0.22, 0.5, 0.9, 0.97], sillV: 0.1, sillMat: 'clad', split: 0.44, frontBumper: 1, rearBumper: 1,
      hood: [0.66, 2.14, 0.7], boot: [-2.27, -2.08, 0.56], door: [-0.84, 0.5],
      // A long spine down the bonnet with a hollow each side of it
      relief: (a, s) => (0.03 * smooth(0.3, 0.12, a) - 0.018 * smooth(0.22, 0.4, a) * smooth(0.66, 0.5, a)) * smooth(0.55, 0.9, s) * smooth(2.4, 1.7, s),
      cab: {
        cowl: 0.58, head: -0.18, base: -2.06, tail: -0.86, sf: 0.22, sr: 0.2, bulge: 0.026, crown: 0.045, bowR: 0.075, bowF: 0.02, ag: 0.84,
        xb: [[0, 0.5], [0.3, 0.7], [0.6, 0.8], [1, 0.78]], xr: [[0, 0.45], [0.5, 0.555], [1, 0.53]], roof: [[0, 1.18], [0.5, 1.218], [1, 1.19]],
        win: [[0.27, 0.44, 'body'], [0.46, 0.965, 'doorL']], pillar: 'paint', aPillar: 'paint',
      },
      extra(B, L, K) {
        const { rear, front, side, top } = L.S;
        // Tail: a long drop of light each side, thick at the haunch and drawn to a point near the middle
        B.strip(rear, [[0.24, 0.7, 0.74], [0.6, 0.665, 0.77], [0.92, 0.6, 0.8], [0.985, 0.64, 0.78]], 0.004, 'gloss');
        B.strip(rear, [[0.28, 0.712, 0.728], [0.6, 0.69, 0.75], [0.9, 0.63, 0.775], [0.96, 0.66, 0.76]], 0.018, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0, 0.835, 0.855], [0.7, 0.835, 0.855], [0.93, 0.83, 0.845]], 0.012, 'chrome');
        B.strip(rear, [[0, 0.5, 0.64], [0.27, 0.5, 0.64]], 0.01, 'plate');
        B.strip(rear, [[0, 0.03, 0.26], [0.56, 0.03, 0.26], [0.72, 0.08, 0.2]], 0.008, 'clad', 'rearBumper');
        for (const a of [0.5]) { const p = rear.at(a, 0.17); for (const s of [-1, 1]) pipe(B, p[0] + s * 0.055, p[1], p[2] - 0.03, 0.048, 'rearBumper', 0.22, 'chrome'); }
        // Face: a tall oval mouth with a chrome rim and fine bars, lamps set upright and swept back over the wings
        B.strip(front, [[0, 0.12, 0.72], [0.2, 0.13, 0.71], [0.36, 0.2, 0.64], [0.42, 0.3, 0.54]], 0.012, 'chrome', 'body');
        B.strip(front, [[0, 0.15, 0.69], [0.19, 0.16, 0.68], [0.34, 0.225, 0.615], [0.39, 0.31, 0.53]], 0.016, 'gap', 'body');
        for (const [a, v0, v1] of [[0.0, 0.17, 0.67], [0.075, 0.17, 0.67], [0.15, 0.18, 0.66], [0.225, 0.2, 0.64], [0.3, 0.24, 0.6]]) B.strip(front, [[a, v0, v1], [a + 0.014, v0, v1]], 0.022, 'steel');
        B.strip(front, [[0.66, 0.6, 0.68], [0.8, 0.62, 0.9], [0.93, 0.68, 0.98], [0.97, 0.76, 0.97]], 0.004, 'gloss');
        B.strip(front, [[0.7, 0.63, 0.67], [0.8, 0.645, 0.74], [0.93, 0.7, 0.79]], 0.014, 'head', 'body', { edge: 'chrome' });
        inset(B, front, 0.875, 0.865, [[0, 0.044, 'chrome'], [0.014, 0.04, 'head'], [0.018, 0, 'head']], 12);
        B.strip(front, [[0.6, 0.14, 0.34], [0.86, 0.17, 0.36]], 0.004, 'mesh', 'frontBumper', { edge: 'gloss' });
        B.strip(front, [[0, 0, 0.05], [0.97, 0, 0.06]], 0.024, 'clad', 'frontBumper');
        // Vent behind the front wheel, with a spear running back from it along the door
        B.strip(side, [[0.62, 0.36, 0.68], [0.92, 0.3, 0.7]], 0.004, 'mesh', 'body', { edge: 'gloss' });
        B.strip(side, [[0.54, 0.505, 0.53], [0.98, 0.495, 0.54]], 0.02, 'chrome');
        B.strip(side, [[-0.8, 0.515, 0.522], [0.47, 0.505, 0.53]], 0.012, 'chrome', 'doorL');
        B.strip(side, [[-0.92, 0.02, 0.09], [1.04, 0.02, 0.09]], 0.022, 'clad');
        B.strip(K.S.side, [[0.26, 0.05, 0.075], [0.97, 0.05, 0.075]], 0.006, 'chrome');
        B.wearing('hood0', () => { for (const s of [0.95, 1.05, 1.15]) B.strip(top, [[0.36, s, s + 0.035], [0.56, s - 0.05, s - 0.015]], 0.005, 'mesh', 'hood'); });
        handle(B, side, -0.6, 0.83, 'chrome');
        mirrorArm(B, K, 'paint', 0.95);
        engine(B, 0.85, 1.75, 0.76, 0.3);
      },
    },

    // Hypercar: cabin pushed forward into a teardrop, wings standing clear of a sunken nose, long tail with a fin.
    nightjar: {
      scoop: [0.2, 0.05], scoopAt: 0.75, markZ: 0.12, step: 0.2,
      ends: [-2.35, 2.35],
      wheels: [{ x: 0.89, z: 1.42, r: 0.34, w: 0.26, arch: 0.372, style: 'twin', n: 7, rim: 'dark', wall: 0.78 }, { x: 0.875, z: -1.4, r: 0.365, w: 0.34, arch: 0.4, style: 'twin', n: 7, rim: 'dark', wall: 0.78 }],
      bot: [[-2.35, 0.34], [-1.9, 0.2], [-1, 0.11], [1.5, 0.1], [2.35, 0.13]],
      top: [[-2.35, 0.8], [-1.95, 0.84], [-1.4, 0.855], [-0.8, 0.76], [-0.1, 0.66], [0.7, 0.655], [1.15, 0.72], [1.45, 0.745], [1.85, 0.62], [2.35, 0.36]],
      W: [[-2.35, 0.97], [-1.9, 1.02], [-1.4, 1.04], [-0.7, 0.985], [0.1, 0.92], [0.7, 0.93], [1.42, 1.025], [1.85, 1.01], [2.35, 0.9]],
      crown: [[-2.35, -0.06], [-1.4, -0.05], [-0.4, 0], [0.8, -0.02], [1.42, -0.17], [1.9, -0.1], [2.35, 0.0]],
      sec: [[0, 0.05], [0.12, 0.02], [0.24, 0.055], [0.42, 0.075], [0.6, 0.02], [0.7, 0], [0.8, 0.012], [0.92, 0.05], [1, 0.12]],
      nose: [[0, 0], [0.2, 0.03], [0.5, 0.12], [1, 0.34]],
      tail: [[0, 0.4], [0.3, 0.2], [0.42, 0.12], [0.5, 0.1], [0.84, 0.05], [0.92, 0], [1, 0.01]],
      planF: [0.42, 2.2], planR: [0.12, 3.6], flare: 0.012, rows: [0.24, 0.42, 0.6, 0.7, 0.8, 0.9, 0.96],
      cols: [0.28, 0.55, 0.88, 0.96], sillV: 0.12, sillMat: 'gloss', split: 0.4, frontBumper: 1, rearBumper: 1,
      hood: [1.34, 2.02, 0.5], boot: [-2.2, -1.5, 0.58], door: [-0.34, 1.0],
      topMat: (a, s) => (s < -1.3 && a < 0.6 ? 'gloss' : null),
      cab: {
        cowl: 1.32, head: 0.42, base: -1.36, tail: -0.12, sf: 0.36, sr: 0.24, bulge: 0.03, crown: 0.045, bowR: 0.0, bowF: 0.045, ag: 0.9,
        xb: [[0, 0.2], [0.35, 0.52], [0.65, 0.72], [1, 0.66]], xr: [[0, 0.3], [0.5, 0.43], [1, 0.41]], roof: [[0, 0.985], [0.5, 1.022], [1, 1.0]],
        win: [[0.5, 0.965, 'doorL']], pillar: 'paint', aPillar: 'gloss', roofMat: 'roofBlack', back: -0.45,
      },
      extra(B, L, K) {
        const { rear, front, side, top } = L.S;
        // Fin from the roof to the tail
        B.sweep([[-0.4, 1.0, 1.045], [-0.9, 0.86, 1.03], [-1.5, 0.76, 1.0], [-1.98, 0.74, 0.985], [-2.14, 0.74, 0.8]].map(([z, y0, y1]) => [[0, y0, z], [0, y1, z], [0.007, y1 - 0.01, z], [0.014, y0, z]]), 'paint', 'body');
        // Tail: an open black back with three upright needles of light at each corner
        B.strip(rear, [[0, 0.43, 0.88], [0.94, 0.44, 0.88], [0.985, 0.5, 0.84]], 0.004, 'mesh', 'body', { edge: 'gloss' });
        for (const [a, v] of [[0.66, 0.56], [0.77, 0.52], [0.88, 0.47]]) B.strip(rear, [[a, v, 0.85], [a + 0.032, v, 0.85]], 0.032, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0, 0.83, 0.86], [0.6, 0.83, 0.86]], 0.012, 'tail', 'body', { edge: 'ruby' });
        for (const [x, y] of [[0.075, 0.66]]) pipe(B, x, y, -2.37, 0.062, 'body', 0.3, 'steel', 16);
        B.strip(rear, [[0, 0.46, 0.56], [0.25, 0.46, 0.56]], 0.018, 'plate');
        B.strip(rear, [[0, 0.02, 0.38], [0.95, 0.03, 0.38]], 0.005, 'gap', 'rearBumper', { edge: 'gloss' });
        for (const x of [0.16, 0.34, 0.52, 0.7]) B.box(x, x + 0.012, 0.13, 0.5, -2.24, -1.9, 'gloss', 'rearBumper', { c: 0, f: q => [q[0], q[1] < 0.3 ? q[1] + (-1.9 - q[2]) * 0.3 : q[1], q[2]] });
        // Air passes under the shoulder: a long opening ahead of the back wheel, and a blade standing in it
        B.strip(side, [[-0.94, 0.22, 0.72], [-0.7, 0.18, 0.74], [-0.38, 0.3, 0.6]], 0.005, 'gap', 'body', { edge: 'gloss' });
        B.strip(side, [[-0.9, 0.44, 0.49], [-0.42, 0.44, 0.47]], 0.05, 'paint');
        B.strip(side, [[-0.95, 0.02, 0.1], [0.98, 0.02, 0.1]], 0.035, 'gloss');
        B.strip(side, [[1.86, 0.3, 0.7], [1.92, 0.3, 0.66]], 0.004, 'gap', 'body', { edge: 'gloss' });
        for (let i = 0; i < 4; i++) { const s = -1.52 - i * 0.16; B.strip(top, [[0.1, s, s + 0.06], [0.5, s, s + 0.06]], 0.018, 'dark', 'boot'); }
        // Face: a wide splitter, two deep openings, and lamps like claw marks across the wings
        for (const [s, l] of [[1.98, 0.2], [2.07, 0.17]]) B.strip(top, [[0.66, s - 0.02, s + 0.012], [0.9, s - l, s - l + 0.035]], 0.008, 'head', 'body', { edge: 'lens' });
        B.strip(front, [[0, 0.16, 0.36], [0.26, 0.16, 0.36]], 0.004, 'gap', 'frontBumper', { edge: 'gloss' });
        B.strip(front, [[0.36, 0.14, 0.62], [0.84, 0.16, 0.7], [0.92, 0.24, 0.6]], 0.004, 'gap', 'frontBumper', { edge: 'gloss' });
        for (const a of [0.52, 0.7]) B.strip(front, [[a, 0.12, 0.62], [a + 0.02, 0.12, 0.62]], 0.03, 'gloss', 'frontBumper');
        B.strip(front, [[0, 0, 0.1], [0.98, 0, 0.1]], 0.05, 'gloss', 'frontBumper');
        B.wearing('hood0', () => B.strip(top, [[0.1, 1.6, 1.8], [0.4, 1.66, 1.86]], 0.004, 'gap', 'hood', { edge: 'gloss' }));
        mirrorArm(B, K, 'gloss', 0.9, 0.93);
        engine(B, -2.05, -1.55, 0.8, 0.3);
      },
    },

    // ------------------------------------------------------------ traffic: fewer lines, plainer faces
    saloon: {
      turn: [[0.8, 0.97, 0.56, 0.62], [0.82, 0.985, 0.655, 0.72]], lo: 1, ends: [-2.25, 2.25], step: 0.55, archN: 6,
      wheels: [{ x: 0.79, z: 1.38, r: 0.32, w: 0.2, arch: 0.37 }, { x: 0.79, z: -1.3, r: 0.32, w: 0.2, arch: 0.37 }],
      bot: [[-2.25, 0.28], [-1.7, 0.21], [1.7, 0.19], [2.25, 0.23]],
      top: [[-2.25, 0.96], [-1.7, 0.965], [-0.8, 0.935], [0.8, 0.9], [1.38, 0.87], [1.9, 0.8], [2.25, 0.7]],
      W: [[-2.25, 0.84], [-1.7, 0.9], [0, 0.905], [1.5, 0.9], [2.25, 0.8]], crown: [[-2.25, 0.01], [1, 0.05], [2.25, 0.05]],
      sec: [[0, 0.06], [0.14, 0.015], [0.62, 0], [0.7, 0.02], [0.9, 0.035], [1, 0.08]],
      nose: [[0, 0.05], [0.2, 0], [0.5, 0.02], [0.85, 0.08], [1, 0.16]], tail: [[0, 0.1], [0.25, 0.01], [0.48, 0], [0.55, 0.04], [0.92, 0.05], [1, 0.03]],
      planF: [0.36, 2.3], planR: [0.24, 2.8], rows: [0.63, 0.71, 0.92], cols: [0.4, 0.93], split: 0.5, sillV: 0.13, sillMat: 'clad', frontBumper: 1, rearBumper: 1,
      hood: [0.98, 2.0, 0.76], boot: [-2.18, -1.62, 0.76], door: [-0.98, 0.84],
      cab: {
        cowl: 0.92, head: 0.2, base: -1.6, tail: -0.95, sf: 0.15, sr: 0.1, bulge: 0.02, crown: 0.03, bowR: 0.02, qstep: 0.4,
        xb: [[0, 0.7], [0.3, 0.79], [1, 0.78]], xr: [[0, 0.56], [0.5, 0.61], [1, 0.58]], roof: [[0, 1.38], [0.5, 1.42], [1, 1.39]], win: [[0.17, 0.27, 'body'], [0.285, 0.565, 'doorL'], [0.59, 0.965, 'doorL']],
      },
      extra(B, L, K) {
        const { rear, front, side } = L.S;
        B.strip(rear, [[0.5, 0.64, 0.84], [0.8, 0.6, 0.86], [0.99, 0.62, 0.84]], 0.012, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0, 0.82, 0.86], [0.5, 0.82, 0.86]], 0.012, 'steel');
        B.strip(rear, [[0, 0.62, 0.77], [0.29, 0.62, 0.77]], 0.008, 'plate');
        B.strip(rear, [[0, 0.03, 0.22], [0.8, 0.03, 0.22]], 0.006, 'clad', 'rearBumper');
        B.strip(front, [[0.52, 0.66, 0.84], [0.8, 0.64, 0.88], [0.98, 0.68, 0.88]], 0.01, 'head', 'body', { edge: 'lens' });
        B.strip(front, [[0, 0.62, 0.84], [0.44, 0.62, 0.84]], 0.008, 'mesh', 'body', { edge: 'steel' });
        B.strip(front, [[0, 0.12, 0.34], [0.7, 0.12, 0.34]], 0.006, 'mesh', 'frontBumper');
        B.strip(side, [[-0.09, 0.14, 1], [-0.078, 0.14, 1]], 0.002, 'gap', 'doorL');
        for (const s of [0.05, -0.8]) handle(B, side, s, 0.83, 'trim');
        mirrorArm(B, K, 'paint');
        engine(B, 1.1, 1.7, 0.8);
      },
    },

    estate: {
      turn: [[0.8, 0.97, 0.56, 0.62], [0.8, 0.96, 0.6, 0.7]], lo: 1, ends: [-2.35, 2.35], step: 0.55, archN: 6,
      wheels: [{ x: 0.8, z: 1.43, r: 0.325, w: 0.2, arch: 0.375 }, { x: 0.8, z: -1.35, r: 0.325, w: 0.2, arch: 0.375 }],
      bot: [[-2.35, 0.3], [-1.8, 0.22], [1.7, 0.2], [2.35, 0.24]],
      top: [[-2.35, 0.95], [-1.4, 0.96], [0, 0.93], [0.9, 0.91], [1.43, 0.89], [2, 0.83], [2.35, 0.74]],
      W: [[-2.35, 0.86], [-1.7, 0.91], [0, 0.915], [1.5, 0.915], [2.35, 0.83]], crown: [[-2.35, 0], [1, 0.05], [2.35, 0.04]],
      sec: [[0, 0.06], [0.14, 0.015], [0.56, 0], [0.64, 0.018], [0.9, 0.03], [1, 0.07]],
      nose: [[0, 0.05], [0.2, 0], [0.5, 0.02], [0.85, 0.05], [1, 0.12]], tail: [[0, 0.1], [0.25, 0.01], [0.48, 0], [0.55, 0.05], [1, 0.07]],
      planF: [0.3, 2.6], planR: [0.2, 3], rows: [0.57, 0.65, 0.92], cols: [0.4, 0.93], split: 0.5, sillV: 0.13, sillMat: 'clad', frontBumper: 1, rearBumper: 1,
      hood: [1.03, 2.12, 0.78], door: [-0.95, 0.88],
      cab: {
        cowl: 0.97, head: 0.28, base: -2.24, tail: -1.92, sf: 0.14, sr: 0.09, bulge: 0.02, crown: 0.03, bowR: 0.02, qstep: 0.4, ag: 0.8,
        xb: [[0, 0.74], [0.3, 0.8], [1, 0.79]], xr: [[0, 0.6], [0.5, 0.63], [1, 0.6]], roof: [[0, 1.4], [0.5, 1.43], [1, 1.41]], win: [[0.07, 0.37, 'body'], [0.39, 0.62, 'doorL'], [0.64, 0.965, 'doorL']], rearPart: 'boot',
      },
      extra(B, L, K) {
        const { rear, front, side } = L.S;
        B.strip(rear, [[0.78, 0.56, 1], [0.97, 0.58, 1]], 0.012, 'tail', 'body', { edge: 'ruby' });
        B.strip(K.S.rear, [[0.84, 0.0, 0.62], [0.99, 0, 0.56]], 0.012, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0, 0.66, 0.82], [0.29, 0.66, 0.82]], 0.008, 'plate', 'boot');
        B.strip(rear, [[0, 0.88, 0.92], [0.7, 0.88, 0.92]], 0.012, 'steel', 'boot');
        B.strip(rear, [[0, 0.03, 0.24], [0.85, 0.03, 0.24]], 0.008, 'clad', 'rearBumper');
        B.strip(front, [[0.56, 0.64, 0.84], [0.98, 0.66, 0.86]], 0.01, 'head', 'body', { edge: 'lens' });
        B.strip(front, [[0, 0.62, 0.86], [0.5, 0.62, 0.86]], 0.008, 'mesh', 'body', { edge: 'steel' });
        B.strip(front, [[0, 0.12, 0.34], [0.8, 0.12, 0.34]], 0.006, 'mesh', 'frontBumper');
        B.strip(K.S.roof, [[0.86, 0.06, 0.9], [0.91, 0.06, 0.9]], 0.035, 'trim');
        B.strip(side, [[-0.05, 0.14, 1], [-0.038, 0.14, 1]], 0.002, 'gap', 'doorL');
        for (const s of [0.1, -0.78]) handle(B, side, s, 0.82, 'trim');
        mirrorArm(B, K, 'paint');
        engine(B, 1.1, 1.8, 0.82);
      },
    },

    cab: {
      // A purpose-built taxi: upright, tall roof, bottle green under a cream roof. It ignores the everyday paint colours.
      turn: [[0.84, 0.97, 0.52, 0.6], [0.77, 0.92, 0.6, 0.69]], lo: 1, ends: [-2.3, 2.3], step: 0.55, archN: 6,
      wheels: [{ x: 0.8, z: 1.4, r: 0.33, w: 0.2, arch: 0.385 }, { x: 0.8, z: -1.35, r: 0.33, w: 0.2, arch: 0.385 }],
      bot: [[-2.3, 0.3], [-1.8, 0.23], [1.7, 0.22], [2.3, 0.26]],
      top: [[-2.3, 0.98], [-1.7, 1.02], [0, 0.99], [0.9, 0.97], [1.4, 0.96], [2, 0.91], [2.3, 0.83]],
      W: [[-2.3, 0.86], [-1.7, 0.915], [0, 0.92], [1.5, 0.915], [2.3, 0.84]], crown: [[-2.3, 0.01], [1, 0.06], [2.3, 0.06]],
      sec: [[0, 0.05], [0.14, 0.012], [0.58, 0], [0.66, 0.018], [0.9, 0.03], [1, 0.07]],
      nose: [[0, 0.04], [0.2, 0], [0.45, 0], [0.5, 0.04], [0.85, 0.06], [1, 0.14]], tail: [[0, 0.08], [0.25, 0], [0.45, 0], [0.52, 0.05], [1, 0.1]],
      planF: [0.28, 2.6], planR: [0.24, 2.6], rows: [0.59, 0.67, 0.92], cols: [0.4, 0.93], split: 0.46, sillV: 0.13, sillMat: 'clad', bumperMat: 'trim', frontBumper: 1, rearBumper: 1,
      hood: [0.98, 2.08, 0.74], boot: [-2.16, -1.86, 0.74], door: [-1.0, 0.82], recolour: 'green',
      cab: {
        cowl: 0.94, head: 0.36, base: -1.86, tail: -1.42, sf: 0.13, sr: 0.12, bulge: 0.02, crown: 0.045, bowR: 0.03, qstep: 0.4, ag: 0.78,
        xb: [[0, 0.74], [0.3, 0.81], [1, 0.8]], xr: [[0, 0.62], [0.5, 0.66], [1, 0.63]], roof: [[0, 1.55], [0.5, 1.6], [1, 1.56]], win: [[0.12, 0.27, 'body'], [0.29, 0.57, 'doorL'], [0.59, 0.96, 'doorL']], skin: 'cream', pillar: 'green',
      },
      extra(B, L, K) {
        const { rear, front, side } = L.S;
        B.strip(rear, [[0.74, 0.56, 0.94], [0.93, 0.58, 0.92]], 0.014, 'tail', 'body', { edge: 'chrome' });
        B.strip(rear, [[0, 0.66, 0.84], [0.29, 0.66, 0.84]], 0.008, 'plate');
        B.strip(front, [[0, 0.54, 0.86], [0.4, 0.54, 0.86], [0.46, 0.6, 0.8]], 0.012, 'mesh', 'body', { edge: 'chrome' });
        for (const a of [0.12, 0.26]) B.strip(front, [[a, 0.55, 0.85], [a + 0.03, 0.55, 0.85]], 0.024, 'chrome');
        const e = L.P(0.72, 0.7, L.zf); round(B, e[0], e[1], e[2] + 0.01, 0.1, 1, 'head', 'body', 'chrome', 12);
        for (let i = 0; i < 9; i++) { const s = -0.94 + i * 0.196, v = i % 2 ? 0.7 : 0.765; B.strip(side, [[s, v, v + 0.065], [s + 0.17, v, v + 0.065]], 0.004, 'cream', 'doorL'); }
        B.box(0, 0.24, 1.63, 1.72, 0.02, 0.14, 'head', 'body', { c: 0.025 });
        B.box(0, 0.27, 1.62, 1.645, -0.01, 0.17, 'gloss', 'body', { c: 0.008 });
        B.strip(side, [[-0.11, 0.14, 1], [-0.098, 0.14, 1]], 0.002, 'gap', 'doorL');
        for (const s of [0.05, -0.24]) handle(B, side, s, 0.88, 'chrome');
        mirrorArm(B, K, 'trim');
        engine(B, 1.1, 1.75, 0.88);
      },
    },

    van: {
      turn: [[0.8, 0.96, 0.46, 0.54], [0.875, 0.96, 0.5, 0.62]], lo: 1, ends: [-2.6, 2.6], step: 0.65, archN: 6,
      wheels: [{ x: 0.87, z: 1.75, r: 0.35, w: 0.22, arch: 0.41 }, { x: 0.87, z: -1.5, r: 0.35, w: 0.22, arch: 0.41 }],
      bot: [[-2.6, 0.36], [0, 0.3], [2.6, 0.3]],
      top: [[-2.6, 1.22], [0.9, 1.22], [1.6, 1.2], [2.1, 1.12], [2.6, 0.94]],
      W: [[-2.6, 0.985], [0, 1.0], [1.7, 1.0], [2.6, 0.9]], crown: [[-2.6, 0], [1.5, 0.05], [2.6, 0.08]],
      sec: [[0, 0.04], [0.12, 0.008], [0.4, 0], [0.48, 0.015], [1, 0.03]],
      nose: [[0, 0.05], [0.2, 0], [0.45, 0.01], [0.8, 0.07], [1, 0.2]], tail: [[0, 0.02], [0.2, 0], [1, 0.02]],
      planF: [0.34, 2.4], planR: [0.05, 5], rows: [0.38, 0.5], cols: [0.45, 0.93], split: 0.3, sillV: 0.1, sillMat: 'clad', bumperMat: 'clad', frontBumper: 1, rearBumper: 1,
      hood: [1.72, 2.36, 0.8], door: [0.3, 1.24],
      cab: {
        cowl: 1.68, head: 0.86, base: -2.57, tail: -2.5, sf: 0.18, sr: 0.03, bulge: 0.02, crown: 0.045, qstep: 0.4, ag: 0.84, noBack: 1,
        xb: [[0, 0.965], [0.75, 0.97], [1, 0.9]], xr: [[0, 0.86], [0.8, 0.86], [1, 0.8]], roof: [[0, 2.17], [0.6, 2.2], [1, 2.12]], win: [[0.715, 0.96, 'doorL']], rearPart: 'boot',
      },
      extra(B, L, K) {
        const { rear, front, side } = L.S, R = K.S.rear;
        B.strip(rear, [[0.86, 0.42, 1], [0.97, 0.42, 1]], 0.014, 'tail', 'body', { edge: 'ruby' });
        B.strip(rear, [[0, 0.34, 1], [0.008, 0.34, 1]], 0.003, 'gap', 'boot');
        B.strip(R, [[0, 0.02, 0.92], [0.008, 0.02, 0.92]], 0.003, 'gap', 'boot');
        B.strip(R, [[0.1, 0.24, 0.76], [0.78, 0.24, 0.76]], 0.006, 'glass', 'boot', { edge: 'trim' });
        B.strip(rear, [[0, 0.17, 0.25], [0.27, 0.17, 0.25]], 0.058, 'plate', 'rearBumper');
        for (const v of [0.2, 0.7]) B.strip(R, [[0.94, v, v + 0.06], [1, v, v + 0.06]], 0.02, 'trim', 'boot');
        B.strip(rear, [[0, 0.16, 0.26], [0.97, 0.16, 0.26]], 0.05, 'clad', 'rearBumper');
        B.strip(front, [[0.6, 0.58, 0.84], [0.97, 0.56, 0.9]], 0.012, 'head', 'body', { edge: 'lens' });
        B.strip(front, [[0, 0.5, 0.74], [0.54, 0.5, 0.74]], 0.008, 'mesh', 'body', { edge: 'clad' });
        B.strip(side, [[-2.4, 0.4, 0.46], [0.24, 0.4, 0.46]], 0.012, 'clad', 'body');
        B.strip(side, [[-1.0, 0.12, 0.99], [-0.988, 0.12, 0.99]], 0.002, 'gap', 'body');
        handle(B, side, 0.42, 0.86, 'trim');
        mirrorArm(B, K, 'clad', 1.3);
        engine(B, 1.8, 2.2, 1.06);
      },
    },

    boxtruck: {
      turn: [[0.7, 0.95, 0.47, 0.495], null], lo: 1, ends: [1.75, 3.7], step: 0.65, archN: 6,
      wheels: [{ x: 1.0, z: 2.72, r: 0.46, w: 0.26, arch: 0.54 }, { x: 0.98, z: -2.15, r: 0.46, w: 0.42 }],
      bot: [[1.75, 0.55], [3.7, 0.5]], top: [[1.75, 1.42], [3.2, 1.42], [3.7, 1.36]],
      W: [[1.75, 1.06], [3.1, 1.08], [3.7, 1.04]], crown: 0.02,
      sec: [[0, 0.03], [0.14, 0], [0.6, 0], [0.68, 0.015], [1, 0.03]], nose: [[0, 0.03], [0.2, 0], [0.42, 0], [0.48, 0.05], [1, 0.12]], tail: 0,
      planF: [0.2, 3], planR: [0.02, 6], rows: [0.6, 0.69], cols: [0.45, 0.93], split: 0.45, sillV: 0.14, sillMat: 'clad', bumperMat: 'clad', frontBumper: 1, door: [1.98, 3.28],
      cab: {
        cowl: 3.54, head: 3.2, base: 1.77, tail: 1.82, sf: 0.14, sr: 0.02, bulge: 0.01, crown: 0.04, qstep: 0.35, ag: 0.88, noBack: 1,
        xb: [[0, 1.0], [1, 1.0]], xr: [[0, 0.93], [1, 0.9]], roof: [[0, 2.3], [0.5, 2.32], [1, 2.26]], win: [[0.2, 0.94, 'doorL']],
      },
      extra(B, L, K) {
        const { front, side } = L.S;
        // Cargo box: off-white panels on a dark frame, with a stripe that takes the paint colour.
        const n = [2, 2, 5];
        B.box(0, 1.2, 0.98, 3.18, -3.68, 1.62, 'white', 'bed', { c: 0.03, n, skip: '-z' });
        B.box(1.19, 1.212, 1.32, 1.62, -3.64, 1.58, 'paint', 'bed', { c: 0.004, n: [1, 1, 5] });
        for (const z of [-3.66, 1.54]) B.box(1.17, 1.22, 0.96, 3.2, z - 0.03, z + 0.07, 'steel', 'bed', { c: 0 });
        B.box(0, 1.22, 0.9, 1.0, -3.7, 1.62, 'dark', 'bed', { c: 0, n: [1, 1, 5] });
        B.box(0, 1.06, 1.06, 3.0, -3.7, -3.67, 'steel', 'bed', { c: 0, n: [2, 7, 1] });   // same lines as the shutter slats, so they crumple together
        for (let i = 0; i < 7; i++) { const y = 1.1 + i * 0.265; B.box(0, 1.02, y, y + 0.235, -3.712, -3.69, 'white', 'bed', { c: 0, n: [2, 1, 1] }); }
        B.box(0, 0.24, 1.14, 1.2, -3.74, -3.7, 'trim', 'bed', { c: 0.01 });
        for (const x of [0.25, 0.8]) B.box(x, x + 0.16, 3.08, 3.13, -3.715, -3.68, 'ruby', 'bed', { c: 0.005 });
        // Frame, axle, tail beam
        B.box(0.34, 0.46, 0.66, 0.9, -3.6, 1.8, 'frame', 'body', { c: 0.01, n: [1, 1, 5] });
        B.lathe([[0, 0.1, 'dark'], [0.8, 0.1, 'dark']], [0, 0.46, -2.15], 'x', 8);
        B.box(0.5, 1.14, 0.42, 0.8, -0.6, 1.1, 'clad', 'body', { c: 0.03, n: [1, 1, 2] });
        B.box(0, 1.18, 0.46, 0.62, -3.68, -3.58, 'steel', 'rearBumper', { c: 0.015, n: [4, 1, 1] });
        for (const x of [0.4, 1.02]) B.box(x, x + 0.06, 0.6, 0.92, -3.62, -3.54, 'dark', 'rearBumper', { c: 0.008 });
        B.box(0.66, 1.1, 0.68, 0.84, -3.69, -3.62, 'clad', 'rearBumper', { c: 0.01 });
        B.box(0.84, 1.08, 0.7, 0.82, -3.7, -3.68, 'tail', 'rearBumper', { c: 0.004 });
        B.box(0.7, 0.82, 0.7, 0.82, -3.7, -3.68, 'turn', 'rearBumper', { c: 0.004 });
        B.box(0, 0.26, 0.68, 0.8, -3.64, -3.6, 'plate', 'rearBumper', { c: 0.004 });
        B.box(0.76, 1.18, 0.3, 0.9, -2.84, -2.8, 'rubber', 'body', { c: 0.004 });
        B.box(0, 0.9, 2.3, 3.0, 1.9, 2.7, 'paint', 'body', { c: 0.06, n: [2, 2, 2], f: q => [q[0], q[1], q[2] - Math.max(0, q[1] - 2.4) * (q[2] > 2.3 ? 0.9 : 0)] });
        B.strip(front, [[0.62, 0.5, 0.72], [0.96, 0.5, 0.74]], 0.012, 'head', 'body', { edge: 'dark' });
        B.strip(front, [[0, 0.5, 0.9], [0.56, 0.5, 0.9]], 0.01, 'mesh', 'body', { edge: 'steel' });
        for (const v of [0.6, 0.72]) B.strip(front, [[0, v, v + 0.03], [0.54, v, v + 0.03]], 0.022, 'steel');
        handle(B, side, 2.15, 0.86, 'trim');
        B.box(1.0, 1.2, 1.55, 1.98, 3.3, 3.38, 'clad', 'body', { c: 0.02 });
      },
    },

    bus: {
      turn: [[0.7, 0.94, 0.39, 0.44], [0.82, 0.94, 0.5, 0.6]], lo: 1, ends: [-5.4, 5.4], step: 0.95, archN: 6,
      wheels: [{ x: 1.1, z: 3.15, r: 0.48, w: 0.28, arch: 0.56 }, { x: 1.06, z: -2.9, r: 0.48, w: 0.4, arch: 0.56 }],
      bot: [[-5.4, 0.4], [-4, 0.32], [5.4, 0.32]], top: 1.3, W: [[-5.4, 1.23], [-5, 1.26], [5, 1.26], [5.4, 1.22]], crown: 0,
      sec: [[0, 0.03], [0.1, 0], [1, 0.012]], nose: [[0, 0.06], [0.2, 0], [1, 0.05]], tail: [[0, 0.12], [0.2, 0], [1, 0.02]],
      planF: [0.24, 3], planR: [0.14, 4], rows: [0.5], cols: [0.45, 0.93], split: 0.36, sillV: 0.12, sillMat: 'clad', bumperMat: 'paintDk', frontBumper: 1, rearBumper: 1,
      cab: {
        cowl: 5.35, head: 5.2, base: -5.37, tail: -5.3, sf: 0.22, sr: 0.12, bulge: 0.012, crown: 0.05, qstep: 0.12, g0: 0.03, g1: 0.72, ag: 0.93, noBack: 1,
        xb: [[0, 1.215], [0.04, 1.245], [0.96, 1.245], [1, 1.2]], xr: [[0, 1.1], [0.1, 1.14], [0.9, 1.14], [1, 1.1]], roof: [[0, 2.9], [0.5, 2.92], [1, 2.9]],
        win: [[0.09, 0.24], [0.25, 0.4], [0.41, 0.56], [0.57, 0.72], [0.73, 0.84], [0.85, 0.985]], pillar: 'paint', skin: 'cream',
      },
      extra(B, L, K) {
        const { rear, front, side } = L.S, R = K.S.rear, F = K.S.front;
        B.strip(side, [[-5.2, 0.86, 0.97], [5.1, 0.86, 0.97]], 0.006, 'cream', 'body');
        B.strip(rear, [[0.8, 0.46, 0.96], [0.95, 0.46, 0.96]], 0.014, 'tail', 'body', { edge: 'gloss' });
        B.strip(R, [[0.84, 0.72, 0.8], [0.96, 0.72, 0.8]], 0.014, 'tail');
        B.strip(rear, [[0, 0.44, 0.92], [0.7, 0.44, 0.92]], 0.008, 'mesh', 'body', { edge: 'trim' });
        for (const v of [0.54, 0.66, 0.78]) B.strip(rear, [[0, v, v + 0.035], [0.68, v, v + 0.035]], 0.024, 'paintDk');
        B.strip(R, [[0, 0.3, 0.68], [0.82, 0.3, 0.68]], 0.008, 'glass', 'body', { edge: 'gloss' });
        B.strip(R, [[0, 0.76, 0.86], [0.3, 0.76, 0.86]], 0.012, 'amber', 'body', { edge: 'gloss' });
        B.strip(rear, [[0, 0.14, 0.26], [0.22, 0.14, 0.26]], 0.01, 'plate', 'rearBumper');
        B.strip(F, [[0, 0.78, 0.9], [0.7, 0.78, 0.9]], 0.02, 'amber', 'body', { edge: 'gloss' });
        B.strip(front, [[0.66, 0.46, 0.66], [0.95, 0.46, 0.68]], 0.012, 'head', 'body', { edge: 'gloss' });
        B.strip(front, [[0, 0.44, 0.7], [0.6, 0.44, 0.7]], 0.008, 'gloss');
        B.box(0, 0.8, 2.93, 3.06, -3.6, -1.2, 'cream', 'body', { c: 0.05, n: [1, 1, 2] });
        B.box(0, 0.6, 2.93, 3.03, 1.2, 2.6, 'cream', 'body', { c: 0.05 });
        B.box(1.2, 1.32, 1.7, 2.2, 5.18, 5.28, 'clad', 'body', { c: 0.02 });
      },
      // Doors on the kerb side only, so added after mirroring.
      once(B, L, K) {
        const at = (s, v) => { const p = v < 1 ? L.P(1, Math.max(v, 0.06), s) : K.at(1, v - 1, (s + 5.37) / 10.72); return [-p[0], p[1], p[2]]; };
        for (const [a, b] of [[4.02, 4.98], [-0.6, 0.62]]) for (const [c, d] of [[a, (a + b) / 2 - 0.02], [(a + b) / 2 + 0.02, b]])
          B.strip({ at, sign: 1, us: [], ws: [1] }, [[c, 0.12, 1.7], [d, 0.12, 1.7]], 0.014, 'gloss', 'body');
      },
    },

    // Fuel tanker: a short cab and a polished tank with a red band round it, so it can be told from a long way off. One rigid body.
    tanker: {
      lo: 1, ends: [3.55, 5.6], step: 0.65, archN: 6,
      wheels: [{ x: 1.02, z: 4.5, r: 0.5, w: 0.28, arch: 0.58 }, { x: 1.0, z: -2.55, r: 0.5, w: 0.44 }, { x: 1.0, z: -3.65, r: 0.5, w: 0.44 }],
      bot: [[3.55, 0.6], [5.6, 0.5]], top: [[3.55, 1.5], [5.1, 1.5], [5.6, 1.44]], W: [[3.55, 1.12], [5, 1.14], [5.6, 1.08]], crown: 0.02,
      sec: [[0, 0.03], [0.14, 0], [0.6, 0], [0.68, 0.015], [1, 0.03]], nose: [[0, 0.03], [0.2, 0], [0.42, 0], [0.48, 0.05], [1, 0.12]], tail: 0,
      planF: [0.2, 3], planR: [0.02, 6], rows: [0.6, 0.69], cols: [0.45, 0.93], split: 0.45, sillV: 0.14, sillMat: 'clad', bumperMat: 'clad', frontBumper: 1, door: [3.72, 5.02],
      cab: {
        cowl: 5.44, head: 5.14, base: 3.57, tail: 3.62, sf: 0.14, sr: 0.02, bulge: 0.01, crown: 0.05, qstep: 0.35, ag: 0.88, noBack: 1,
        xb: [[0, 1.06], [1, 1.06]], xr: [[0, 0.98], [1, 0.95]], roof: [[0, 2.72], [0.5, 2.75], [1, 2.68]], win: [[0.24, 0.94, 'doorL']],
      },
      extra(B, L, K) {
        truckFace(B, L, K);
        // Tank: an oval drum with domed ends, ringed at each bay. The band is part of its skin, not stuck on.
        const o = [0, 2.02, 0], rx = 1.2, ry = 1.1, n = 12, bays = [-5.42, -5.3, -4.2, -3.1, -2.0, -1.1, 0.5, 1.5, 3.12, 3.24], ends = { 0: 0.8, 9: 0.8 };
        const ring = (z, k) => Array.from({ length: n + 1 }, (_, i) => { const g = Math.PI * i / n; return [Math.sin(g) * rx * k, o[1] + Math.cos(g) * ry * k, z]; });
        for (let i = 0; i < bays.length - 1; i++) { const a = ring(bays[i], ends[i] || 1), b = ring(bays[i + 1], ends[i + 1] || 1); for (let j = 0; j < n; j++) B.face(a[j], a[j + 1], b[j + 1], b[j], [a[j][0] + a[j + 1][0], a[j][1] + a[j + 1][1] - 2 * o[1], 0], i === 4 || i === 0 || i === 8 ? 'band' : 'silver', 'bed'); }
        for (const [z, dir, z2] of [[-5.42, -1, -5.5], [3.24, 1, 3.3]]) { const a = ring(z, 0.8); for (let j = 0; j < n; j++) B.face(a[j], a[j + 1], [0, o[1], z2], [0, o[1], z2], [0, 0, dir], 'silver', 'bed'); }
        for (const z of [-4.2, -3.1, 0.5, 1.5]) { const a = ring(z - 0.03, 1.012), b = ring(z + 0.03, 1.012); for (let j = 0; j < n; j++) B.face(a[j], a[j + 1], b[j + 1], b[j], [a[j][0] + a[j + 1][0], a[j][1] + a[j + 1][1] - 2 * o[1], 0], 'steel', 'bed'); }
        // Walkway and filler caps on top
        B.box(0, 0.3, 3.09, 3.13, -4.9, 2.8, 'dark', 'bed', { c: 0, n: [1, 1, 5], skip: '-y' });
        for (const z of [-3.7, -1.5, 1.0]) B.lathe([[0, 0.17, 'steel'], [0.13, 0.17, 'steel'], [0.16, 0, 'steel']], [0, 3.13, z], 'y', 8, 'bed');
        // Orange plates at the back and on the flanks
        B.box(0.42, 0.98, 1.0, 1.36, -5.58, -5.52, 'hazard', 'rearBumper', { c: 0 }); B.box(0.4, 1.0, 0.98, 1.38, -5.56, -5.5, 'gap', 'rearBumper', { c: 0 }); B.box(0.44, 0.96, 1.17, 1.19, -5.585, -5.57, 'gap', 'rearBumper', { c: 0 });
        B.box(1.17, 1.215, 1.5, 1.86, 2.0, 2.5, 'hazard', 'bed', { c: 0 });
        trailerTail(B, -5.5, 1.16, 0.62);
        B.box(0.34, 0.5, 0.74, 1.02, -5.4, 3.6, 'frame', 'body', { c: 0, n: [1, 1, 6] });
        for (const z of [-4.6, -3.1, -1.1, 0.6, 2.6]) B.box(0, 0.82, 0.84, 1.1, z, z + 0.14, 'frame', 'body', { c: 0 });
        B.box(0.62, 1.16, 0.5, 0.94, -0.9, 1.5, 'steel', 'body', { c: 0.03, n: [1, 1, 2] });
        B.box(0.72, 1.18, 1.06, 1.1, -4.3, -1.9, 'clad', 'body', { c: 0, n: [1, 1, 3] });
        for (const z of [-2.55, -3.65]) B.lathe([[0, 0.1, 'dark'], [0.8, 0.1, 'dark']], [0, 0.5, z], 'x', 6);
      },
      // Ladder up one side of the back
      once(B) {
        for (const x of [-0.5, -0.14]) B.box(x - 0.018, x + 0.018, 0.9, 3.2, -5.6, -5.565, 'steel', 'bed', { c: 0, n: [1, 3, 1] });
        for (let i = 0; i < 7; i++) B.box(-0.5, -0.14, 1.05 + i * 0.3, 1.08 + i * 0.3, -5.595, -5.57, 'steel', 'bed', { c: 0 });
      },
    },

    // Curtain-sided articulated lorry, drawn as one rigid body with daylight between cab and trailer.
    hauler: {
      lo: 1, ends: [5.05, 7.2], step: 0.65, archN: 6,
      wheels: [{ x: 1.04, z: 6.1, r: 0.5, w: 0.3, arch: 0.58 }, { x: 1.02, z: 3.6, r: 0.5, w: 0.44 }, { x: 1.02, z: -4.1, r: 0.5, w: 0.44 }, { x: 1.02, z: -5.25, r: 0.5, w: 0.44 }],
      bot: [[5.05, 0.6], [7.2, 0.48]], top: [[5.05, 1.6], [6.7, 1.6], [7.2, 1.54]], W: [[5.05, 1.16], [6.6, 1.18], [7.2, 1.12]], crown: 0.02,
      sec: [[0, 0.03], [0.14, 0], [0.6, 0], [0.68, 0.015], [1, 0.03]], nose: [[0, 0.03], [0.2, 0], [0.42, 0], [0.48, 0.05], [1, 0.1]], tail: 0,
      planF: [0.2, 3], planR: [0.02, 6], rows: [0.6, 0.69], cols: [0.45, 0.93], split: 0.45, sillV: 0.14, sillMat: 'clad', bumperMat: 'clad', frontBumper: 1, door: [5.42, 6.68],
      cab: {
        cowl: 7.05, head: 6.82, base: 5.07, tail: 5.12, sf: 0.14, sr: 0.02, bulge: 0.01, crown: 0.05, qstep: 0.35, ag: 0.88, noBack: 1,
        xb: [[0, 1.1], [1, 1.1]], xr: [[0, 1.04], [1, 1.01]], roof: [[0, 2.95], [0.5, 2.98], [1, 2.9]], win: [[0.42, 0.94, 'doorL']],
      },
      extra(B, L, K) {
        truckFace(B, L, K);
        // Roof fairing up to the trailer's height
        B.box(0, 1.0, 2.9, 3.56, 5.12, 6.5, 'paint', 'body', { c: 0.05, n: [2, 2, 2], f: q => [q[0] * (q[1] > 3.2 ? 0.96 : 1), q[1], q[2] - Math.max(0, q[1] - 2.95) * (q[2] > 5.8 ? 1.5 : 0)] });
        // Trailer: a pale roof and frame, coloured curtains hanging in soft folds between posts, straps along the hem
        const z0 = -7.12, z1 = 4.3, n = 20;
        B.box(0, 1.25, 1.12, 3.68, z0, z1, 'white', 'bed', { c: 0, n: [2, 2, 8], skip: '+x' });
        const wave = i => 1.236 + (i % 2 ? 0.016 : 0), cz = i => lerp(z0 + 0.12, z1 - 0.12, i / n);
        for (let i = 0; i < n; i++) for (const [a, b] of [[1.32, 2.4], [2.4, 3.52]]) B.face([wave(i), a, cz(i)], [wave(i + 1), a, cz(i + 1)], [wave(i + 1), b, cz(i + 1)], [wave(i), b, cz(i)], [1, 0, 0], 'paint', 'bed');
        for (const [a, b, m] of [[1.12, 1.32, 'steel'], [3.52, 3.69, 'white']]) B.box(1.2, 1.268, a, b, z0, z1, m, 'bed', { c: 0, n: [1, 1, 8], skip: '-x' });
        for (const z of [z0, z1 - 0.12]) B.box(1.2, 1.262, 1.3, 3.54, z, z + 0.12, 'white', 'bed', { c: 0, n: [1, 2, 1], skip: '-x' });
        for (let i = 1; i < n; i += 2) B.box(1.25, 1.272, 1.2, 1.5, cz(i) - 0.018, cz(i) + 0.018, 'trim', 'bed', { c: 0, skip: '-x-y' });
        // A broad cream panel along the curtain
        for (let i = 4; i < 16; i++) B.face([wave(i) + 0.004, 2.05, cz(i)], [wave(i + 1) + 0.004, 2.05, cz(i + 1)], [wave(i + 1) + 0.004, 2.75, cz(i + 1)], [wave(i) + 0.004, 2.75, cz(i)], [1, 0, 0], 'cream', 'bed');
        // Back doors with their locking bars
        B.box(0, 1.2, 1.2, 3.6, -7.15, -7.11, 'white', 'bed', { c: 0, n: [2, 2, 1], skip: '+z' });
        B.box(0, 0.008, 1.2, 3.6, -7.156, -7.14, 'gap', 'bed', { c: 0, skip: '+z' });
        for (const x of [0.3, 0.86]) B.box(x, x + 0.035, 1.2, 3.58, -7.18, -7.15, 'steel', 'bed', { c: 0, n: [1, 2, 1], skip: '+z' });
        for (const x of [0.1, 0.98]) B.box(x, x + 0.16, 3.58, 3.64, -7.16, -7.12, 'ruby', 'bed', { c: 0 });
        trailerTail(B, -7.12, 1.2, 0.66);
        // Tractor chassis, coupling plate, trailer rails, side guards
        B.box(0.34, 0.48, 0.66, 0.9, 2.6, 5.2, 'frame', 'body', { c: 0, n: [1, 1, 3] }); B.box(0, 0.5, 0.92, 1.02, 3.2, 4.0, 'dark', 'body', { c: 0 });
        B.box(0.4, 0.54, 0.86, 1.14, -7.0, 4.2, 'frame', 'body', { c: 0, n: [1, 1, 7] });
        B.box(0.62, 1.16, 0.44, 0.9, 4.24, 5.0, 'steel', 'body', { c: 0.03 });
        for (const y of [0.56, 0.84]) B.box(1.16, 1.2, y, y + 0.1, -3.3, 2.6, 'steel', 'body', { c: 0, n: [1, 1, 4] });
        for (const z of [-2.9, -0.4, 2.2]) B.box(1.1, 1.17, 0.54, 1.14, z, z + 0.07, 'frame', 'body', { c: 0 });
        for (const z of [1.7]) B.box(0.62, 0.72, 0.36, 1.12, z, z + 0.1, 'frame', 'body', { c: 0 });
        for (const y of [1.3, 1.5]) B.box(0.1, 0.14, y, y + 0.04, 4.25, 5.1, y > 1.4 ? 'band' : 'trim', 'body', { c: 0 });   // air lines across the gap
        for (const z of [3.6, -4.1, -5.25]) B.lathe([[0, 0.1, 'dark'], [0.82, 0.1, 'dark']], [0, 0.5, z], 'x', 6);
        for (const [a, b] of [[2.95, 4.2], [-5.95, -3.45]]) B.box(0.76, 1.22, 1.05, 1.08, a, b, 'clad', 'body', { c: 0, n: [1, 1, 2] });
      },
    },
  };

  // ---------------------------------------------------------------- assembling a car
  const cache = {};
  function pristine(id) {
    if (cache[id]) return cache[id];
    const d = DEFS[id], spec = CARS[id] || TRAFFIC[id], B = Builder();
    B.swap = d.recolour || null; if (d.lo) B.flush = 0.0125;   // edges a centimetre deep do not show on traffic
    const { L, K } = loft(B, d), S = L.S, c = d.cab, down = [0, -1, 0], inward = [-1, 0, 0];
    if (c.open) cockpit(B, L, c); else cabin(B, K, c);
    if (d.hood) hollow(B, S.top, [0, d.hood[2]], d.hood, down, 0.24);
    if (d.boot) hollow(B, S.top, [0, d.boot[2]], d.boot, down, 0.26);
    if (c.rearPart === 'boot') hollow(B, K.S.rear, [0, 1], [0, 0.94], [0, 0, 1], 0.24);
    for (const [on, face, z, dir, s0, s1] of [[d.frontBumper, S.front, L.zf, -1, L.fa + 0.03, L.zf], [d.rearBumper && L.zr < -1, S.rear, L.zr, 1, L.zr, L.ra - 0.03]]) if (on) {
      hollow(B, face, [0, 0.98], [0.06, d.split], [0, 0, dir], 0.12);
      hollow(B, S.side, [s0, s1], [0.06, d.split], inward, 0.1);
      B.inner = true; B.strip(face, [[0, d.split * 0.4, d.split * 0.8], [0.8, d.split * 0.4, d.split * 0.8]], -0.03, 'steel'); B.inner = false;
    }
    if (d.door) {
      hollow(B, S.side, d.door, [d.sillV, 1], inward, 0.3);
      for (const w of c.win || []) if (w[2] === 'doorL') hollow(B, K.S.side, [w[0], w[1]], [c.g0 || 0.07, c.g1 || 0.86], inward, 0.16);
      const zm = (d.door[0] + d.door[1]) / 2, x = L.X(0.6, zm, 0.6) - 0.29, y = L.bot(zm) + 0.12;
      if (!c.open) seat(B, x - 0.05, x + 0.13, y, zm - 0.12);
      B.inner = true; B.strip(S.side, [[d.door[0] + 0.05, 0.42, 0.52], [d.door[1] - 0.05, 0.42, 0.52]], -0.06, 'steel'); B.inner = false;
    }
    underside(B, L, d);
    d.extra(B, L, K);
    // Indicators of everyday traffic: [from, to, bottom, top] on the front and the back.
    if (d.turn) for (const [face, q] of [[S.front, d.turn[0]], [S.rear, d.turn[1]]]) if (q) B.strip(face, [[q[0], q[2], q[3]], [q[1], q[2], q[3]]], 0.026, 'turn');
    if (CARS[id]) { d.half = spec.half.w; d.roofY = c.open ? spec.half.h : c.roof[1][1]; dressUp(B, L, K, d); }
    B.mirror();
    if (c.open) B.wearing('driver', () => driver(B, L, c));
    if (d.once) d.once(B, L, K);
    const data = finish(B, L.bot(0));
    if (TRAFFIC[id]) data.shell = toGeometry(finish(B, L.bot(0), true));   // no innards: ordinary traffic never opens up

    // How far each point may move: nose and tail fold deep, the middle less, and nothing is allowed into a wheel.
    const n = data.slot.length, p = data.pos, h = spec.half;
    data.limit = new Float32Array(n); data.fold = new Float32Array(n * 4);
    const tri = v => Math.abs((v - Math.floor(v)) * 2 - 1);
    for (let i = 0; i < n; i++) {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      let m = lerp(0.2, 0.5, smooth(0.55, 1, Math.abs(z) / h.l)) * (h.h > 2 ? 1.3 : 1);
      for (const w of d.wheels) if (Math.abs(x) > w.x - w.w / 2 - 0.12) m = Math.min(m, 0.012 + 0.7 * Math.max(0, Math.hypot(z - w.z, y - w.r) - w.r - 0.02));
      data.limit[i] = m;
      // Buckling pattern: sharp folds a hand's width apart. Taken from the position, so points that share a place move together.
      const warp = Math.sin(x * 3.1 + 1.3) * 0.35 + Math.sin(y * 4.3 + z * 2.1) * 0.3;
      data.fold[i * 4] = tri(z * 2.6 + y * 1.7 + warp) * 0.6 + tri(x * 3.4 - y * 2.9 + z * 0.8 + warp) * 0.4;
      data.fold[i * 4 + 1] = tri(x * 5.1 + z * 3.3 + warp) - 0.5;
      data.fold[i * 4 + 2] = tri(y * 6.3 + x * 2.7 - warp) - 0.5;
      data.fold[i * 4 + 3] = tri(z * 4.7 - x * 3.9 + warp) - 0.5;
    }
    data.geometry = toGeometry(data); data.shells = {};
    data.half = h; data.def = d; data.rimPaint = MAT[d.wheels[0].rim || 'alloy'][0];
    // Where the body starts to fold, and the lines liveries and glass are laid out from.
    const zs = d.wheels.map(w => [w.z, w.arch || w.r]), fr = zs.reduce((a, w) => (w[0] > a[0] ? w : a)), bk = zs.reduce((a, w) => (w[0] < a[0] ? w : a)), q = h.l * 0.8, y0 = L.top(0), yf = L.top(Math.min(q, L.zf)), yr = L.top(Math.max(-q, L.zr));
    data.ends = [Math.min(h.l - 0.45, fr[0] + fr[1]), Math.max(0.45 - h.l, bk[0] - bk[1])]; data.beltY = y0;
    if (CARS[id]) {
      const mid = (d.door[0] + d.door[1]) / 2, roofY = c.open ? 9 : d.roofY;
      data.marks = { uLine: [y0, (yf - yr) / (2 * q), (yf + yr - 2 * y0) / (2 * q * q), roofY], uMark: [mid + (d.markZ || 0), L.bot(mid) + (y0 - L.bot(mid)) * 0.53, lerp(d.hood[0], d.hood[1], 0.5), c.open ? (d.boot[0] + d.boot[1]) / 2 : (c.head + c.tail) / 2], uCab: [c.back || c.base + 0.15, c.cowl || 0, y0, c.open ? 0 : 1] };
    }
    // Wheels: one shape per distinct size, plus its mirror image for the right-hand side.
    const wheels = {};
    data.wheels = d.wheels.flatMap(w => {
      const k = w.r + '/' + w.w;
      if (!wheels[k]) {
        wheels[k] = twoSides(wheelSoup(w, !d.lo));
      }
      return [1, -1].map((s, i) => ({ geometry: wheels[k][i], at: [s * w.x, w.r, w.z], front: w.z > 0, r: w.r, w: w.w }));
    });
    data.wheelTris = data.wheels.reduce((t, w) => t + w.geometry.index.count / 3, 0);
    return (cache[id] = data);
  }

  // Writes the index of a car in this look, and returns its length. far: without innards. parts: leave out those that are gone.
  function compose(base, out, look, far, parts) {
    let w = 0;
    for (const r of base.runs) if (worn(r.wear, look) && !(far && r.inner) && !(parts && parts[r.part] && parts[r.part].gone)) { out.set(base.idx.subarray(r.start, r.start + r.count), w); w += r.count; }
    return w;
  }
  // Undamaged body in a given look: the car's own vertices with an index of its own, shared by every car that looks the same.
  function shell(base, look, far) {
    const key = look.wing * 9 + look.kit * 3 + look.hood + (far ? 100 : 0);
    if (base.shells[key]) return base.shells[key];
    const g = new THREE.BufferGeometry(), idx = base.idx.slice(), n = compose(base, idx, look, far);
    for (const k in base.geometry.attributes) g.setAttribute(k, base.geometry.attributes[k]);
    g.setIndex(new THREE.BufferAttribute(idx.slice(0, n), 1)); g.boundingSphere = base.geometry.boundingSphere;
    g.boundingBox = new THREE.Box3(); for (const r of base.runs) if (worn(r.wear, look)) g.boundingBox.union(r.box);
    return (base.shells[key] = g);
  }
  const tmpM = new THREE.Matrix4(), tmpV = new V3(), tmpD = new V3(), GLASS = Math.round(0.4 * 255);
  const HOLD = { mirrorL: 0.04, mirrorR: 0.04, wing: 0.12, skirtL: 0.12, skirtR: 0.12, frontBumper: 0.2, rearBumper: 0.2, rack: 0.15 };   // how much a part takes before it can fly off
  const flash = side => (side && G.time * 1.4 % 1 < 0.55 ? Math.sign(side) : 0);

  function build(id, start) {
    const base = pristine(id), root = new THREE.Group(), mat = makeMaterial(), U = mat.userData, body = new THREE.Mesh(base.geometry, mat), far = { on: false };
    root.name = id;
    const shade = m => { m.castShadow = m.receiveShadow = true; return m; };
    root.add(shade(body));
    const wheels = base.wheels.map(w => { const m = shade(new THREE.Mesh(w.geometry, mat)); m.rotation.order = 'YXZ'; root.add(m); return m; });
    if (base.marks) { U.uSize.value.set(base.half.w, base.half.h, base.half.l); for (const k of ['uLine', 'uMark', 'uCab']) U[k].value.set(...base.marks[k]); }
    const parts = {};
    let look = null, lastSpin = 0, own = null, used = false;   // own: the car's private copy of the geometry, made at the first dent
    const loose = [];                       // pieces taken off since the last reset
    const glass = [0, 0, 0, 0, 0];          // 0 whole, 1 cracked, 2 gone; by pane
    const frame = { nose: 0, tail: 0, roof: 0, twist: 0, bend: 0 }, bent = wheels.map(() => 0);   // how far the car as a whole is folded

    function claim() {
      if (used) return;
      if (!own) {
        own = { pos: base.pos.slice(), nrm: base.nrm.slice(), col: base.col.slice(), amat: base.amat.slice(), idx: base.idx.slice(), rest: null, only: new Uint8Array(base.slots), live: new Uint8Array(base.slot.length), count: 0 };
        own.geometry = toGeometry(own); own.geometry.setAttribute('aRest', base.geometry.attributes.position);
        for (const k of ['position', 'normal', 'color', 'aMat']) own.geometry.attributes[k].setUsage(THREE.DynamicDrawUsage);
      } else { own.pos.set(base.pos); own.nrm.set(base.nrm); own.col.set(base.col); own.amat.set(base.amat); upload(); }
      used = true; body.geometry = own.geometry; recut();
    }
    function upload() { const a = own.geometry.attributes; a.position.needsUpdate = a.normal.needsUpdate = a.color.needsUpdate = a.aMat.needsUpdate = true; }
    // Which triangles the damaged copy still draws: the look's own runs, less what has come off.
    function recut() {
      own.count = compose(base, own.idx, look, false, parts); own.geometry.setDrawRange(0, own.count); own.geometry.index.needsUpdate = true;
      own.live.fill(0); for (let i = 0; i < own.count; i++) own.live[own.idx[i]] = 1;
    }
    function fitWheels() {
      const wide = look.kit === 2, r = look.rims;
      wheels.forEach((m, i) => {
        const w = base.wheels[i], side = i % 2, swap = far.on && !base.def.lo ? plainWheel || (plainWheel = twoSides(wheelSoup(UNIT, false))) : r ? rims(r) : null;
        m.geometry = swap ? swap[side] : w.geometry;
        m.scale.set((swap ? w.w / UNIT.w : 1) * (wide ? 1.14 : 1), swap ? w.r / UNIT.r : 1, swap ? w.r / UNIT.r : 1);
        m.position.set(w.at[0] + (side ? -1 : 1) * ((wide ? 0.032 : 0) - Math.abs(bent[i]) * 0.25), w.at[1], w.at[2] - (w.front ? 1 : -1) * Math.abs(bent[i]) * 0.5); m.rotation.z = bent[i];
      });
    }

    const model = {
      root, body, wheels, parts, half: base.half, material: mat, glass, frame, hits: 0,
      get look() { return look; },
      // look: { paint, finish, second, livery, rims, rimPaint, wing, kit, hood, tint }. Missing fields mean the car as it left the works; a plain colour string means exactly that in this colour.
      setLook(want) {
        const l = typeof want === 'string' || !want ? { paint: want } : want, n = k => clamp(l[k] | 0, 0, LOOKS[k].length - 1), was = look;
        look = { paint: l.paint || '#b9bcbd', finish: FINISH[l.finish] ? l.finish : 'gloss', second: l.second || '#23262b', rimPaint: l.rimPaint || base.rimPaint, livery: n('livery'), rims: n('rims'), wing: n('wing'), kit: n('kit'), hood: n('hood'), tint: n('tint') };
        U.uPaint.value.set(look.paint); U.uSecond.value.set(look.second); U.uRim.value.set(look.rimPaint); U.uFinish.value.set(...FINISH[look.finish]);
        const c = U.uSecond.value; U.uInk.value.set(c.r * 0.21 + c.g * 0.72 + c.b * 0.07 > 0.18 ? '#15181b' : '#f1ece0');
        let num = l.number | 0; if (!num) { for (const ch of id + look.second) num = (num * 31 + ch.charCodeAt(0)) % 9973; num = 2 + num % 97; }   // the same car keeps its number
        U.uLook.value.set(look.livery, clamp(num, 1, 99), [1, 0.4, 0.07][look.tint], base.def.bedTone || 0);
        if (was && was.wing === look.wing && was.kit === look.kit && was.hood === look.hood && was.rims === look.rims) return;
        for (const k in parts) parts[k].box.makeEmpty();
        for (const r of base.runs) if (r.part !== 'body' && worn(r.wear, look)) (parts[r.part] || (parts[r.part] = { gone: false, hurt: 0, box: new THREE.Box3() })).box.union(r.box);
        for (const k in parts) if (parts[k].box.isEmpty()) delete parts[k];
        if (used) recut(); else body.geometry = shell(base, look, far.on);
        fitWheels();
      },
      setPaint(hex) { look.paint = hex; U.uPaint.value.set(hex); },
      // blink: -1 left, 0 off, 1 right. Only traffic has indicators.
      lights(brake = 0, surge = 0, headOn = false, blink = 0) {
        const h = +headOn;
        U.uLamp.value.set(0.1 + 1.5 * h, 0.12 + 0.35 * h + 1.5 * clamp(brake, 0, 1), 2.6 * clamp(surge, 0, 1)); U.uBlink.value = flash(blink);
      },
      // Far away (false) the innards are left out and the wheels are plain. Damaged cars keep their body whole, since you may see inside.
      detail(near) { if (far.on === !near) return; far.on = !near; if (!used) body.geometry = shell(base, look, far.on); fitWheels(); },
      // Fire damage. k: 0 clean to 1 burnt out. glow: 0 to 1, embers in the creases. Pieces already thrown off burn along with the car.
      char(k, glow = 0) { U.uChar.value.set(clamp(k, 0, 1), clamp(glow, 0, 1)); },
      // steer is a turn about y like yaw: positive swings the front wheels toward +x, the car's left.
      wheelsTo(spin, steer) {
        // Spokes strobe once they turn far enough between two pictures, whatever the speed or slow motion, so that is what sets the blur.
        const turn = Math.abs(spin - lastSpin); lastSpin = spin;
        const u = U.uBlur; u.value += (smooth(0.3, 0.9, turn) - u.value) * 0.35; if (u.value < 0.004) u.value = 0;
        for (let i = 0; i < 4; i++) { wheels[i].rotation.x = spin; if (base.wheels[i].front) wheels[i].rotation.y = steer; }
      },
      // Light and middling knocks scrape and dent, and can never add up to a wreck: how deep and how bare a panel can get depends on the
      // hardest hit it took. Above half strength the whole car folds as well: nose, tail, roof, and a twist along its length.
      dent(point, dirIn, strength) {
        const s = clamp(strength, 0, 1);
        if (s < 0.02) return;
        claim(); model.hits++;
        const n = base.slot.length, P0 = base.pos, { pos, col, amat, only, live } = own, F = base.fold, lim = base.limit, h = base.half;
        // A contact point can float outside the rounded bodywork: move it to the nearest bit of car.
        let px = clamp(point.x, -h.w, h.w), py = clamp(point.y, 0.1, h.h), pz = clamp(point.z, -h.l, h.l), best = 1e9, bi = 0;
        for (let i = 0; i < n; i++) { if (!live[i]) continue; const x = P0[i * 3] - px, y = P0[i * 3 + 1] - py, z = P0[i * 3 + 2] - pz, q = x * x + y * y + z * z; if (q < best) { best = q; bi = i * 3; } }
        px = P0[bi]; py = P0[bi + 1]; pz = P0[bi + 2];
        for (const k in parts) { const q = parts[k].box.distanceToPoint(tmpV.set(px, py, pz)); if (q < 0.4 && s > 0.38) parts[k].hurt += s * s * (1 - q / 0.4); }   // rubbing, however often, never tears a part off
        const d = tmpD.copy(dirIn); if (d.lengthSq() < 1e-6) d.set(-px, 0, -pz); d.normalize();
        const r = 0.42 + 0.95 * s, r2 = r * r * 1.7, deep = 0.03 + 0.1 * s + 0.44 * s * s * s, room = 0.28 + 1.05 * s * s, crease = Math.min(deep, 0.3) * 0.2, soft = d.y < -0.5 && py > base.beltY ? 0.4 : 1, fade = 0.16 + 0.95 * s, floor = 255 * Math.max(0, 0.62 - s);
        only.fill(0);
        for (let i = 0; i < n; i++) {
          const j = i * 3, x = P0[j] - px, y = P0[j + 1] - py, z = P0[j + 2] - pz, q = x * x + y * y + z * z;
          if (q > r2) continue;
          const k = i * 4, t = Math.sqrt(q) / (r * (0.85 + 0.35 * F[k]));   // ragged edge
          if (t >= 1) continue;
          const f = (1 - t) * (1 - t) * (1 + 2 * t), m = deep * soft * f * (0.55 + 0.75 * F[k]), b = crease * Math.sqrt(f) * (1 - f * 0.4);   // soft: a crushed roof is mostly pillars folding, see fold()
          const wx = pos[j] - P0[j], wy = pos[j + 1] - P0[j + 1], wz = pos[j + 2] - P0[j + 2];
          let ox = wx + d.x * m + F[k + 1] * b, oy = wy + d.y * m + F[k + 2] * b, oz = wz + d.z * m + F[k + 3] * b;
          const l = Math.sqrt(ox * ox + oy * oy + oz * oz), L = Math.max(lim[i] * room, Math.sqrt(wx * wx + wy * wy + wz * wz));
          if (l > L) { const g = L / l; ox *= g; oy *= g; oz *= g; }
          pos[j] = P0[j] + ox; pos[j + 1] = Math.max(0.06, P0[j + 1] + oy); pos[j + 2] = P0[j + 2] + oz;
          only[base.slot[i]] = 1;
          col[k + 3] = Math.max(Math.min(col[k + 3], floor), col[k + 3] - 255 * Math.min(1, f * fade));
          // Lamps near the blow break. Kind is stored as thirds of 255: 85 headlamp, 170 tail lamp.
          if ((amat[k + 2] === 85 || amat[k + 2] === 170) && f * s > 0.24) { amat[k + 2] = 0; amat[k] = 200; col[k] *= 0.45; col[k + 1] *= 0.45; col[k + 2] *= 0.45; }
          const pane = base.pane[i];
          if (pane && live[i] && glass[pane] < 2) { const g = f * (0.15 + 1.05 * s); if (g > 0.8) glass[pane] = -2; else if (g > 0.46 && glass[pane] === 0) glass[pane] = -1; }
        }
        const whole = s > 0.5 && fold((s - 0.5) * 2, px, py, pz, d);
        for (let g = 1; g < 5; g++) if (glass[g] < 0) { glass[g] = -glass[g]; paintGlass(g); }
        computeNormals(base, pos, own.idx, own.nrm, whole ? null : only, own.count);
        upload();
      },
      // The part to throw off after a hit at p. A part holds on until it has been hit hard enough, so racing contact leaves the car in one piece.
      partNear(p) {
        let best = 0.45, name = null;
        for (const k in parts) if (!parts[k].gone && parts[k].hurt > (HOLD[k] || 0.3)) { const q = parts[k].box.distanceToPoint(p); if (q < best) { best = q; name = k; } }
        return name;
      },
      // Takes a part off and hands it back as its own mesh, standing where it was in the world. Dispose its geometry when it is done.
      detach(name) {
        const wheel = WHEELS.indexOf(name); if (wheel >= 0) return model.detachWheel(wheel);
        const part = parts[name];
        if (!part || part.gone) return null;
        claim();
        const { pos, nrm, col, amat } = own, map = new Map(), P = [], N = [], C = [], A = [], Q = [], I = [];
        const mid = new V3(), bb = new THREE.Box3(), list = [];
        for (const r of base.runs) if (r.part === name && worn(r.wear, look)) for (let i = r.start; i < r.start + r.count; i++) list.push(base.idx[i]);
        for (const v of list) bb.expandByPoint(tmpV.fromArray(pos, v * 3));
        bb.getCenter(mid);
        for (const v of list) {
          let w = map.get(v);
          if (w === undefined) {
            w = P.length / 3; map.set(v, w); const j = v * 3, k = v * 4;
            for (const back of [0, 1]) {     // outer skin, then a dark inner skin so the panel has two sides
              P.push(pos[j] - mid.x - nrm[j] * 0.014 * back, pos[j + 1] - mid.y - nrm[j + 1] * 0.014 * back, pos[j + 2] - mid.z - nrm[j + 2] * 0.014 * back);
              Q.push(base.pos[j], base.pos[j + 1], base.pos[j + 2]);
              const s = back ? -1 : 1; N.push(nrm[j] * s, nrm[j + 1] * s, nrm[j + 2] * s);
              if (back) { C.push(60, 60, 62, 255); A.push(190, 80, 0, 0); } else { C.push(col[k], col[k + 1], col[k + 2], col[k + 3]); A.push(amat[k], amat[k + 1], 0, amat[k + 3] === GLASS ? 0 : amat[k + 3]); }
            }
          }
          I.push(w);
        }
        for (let i = 0; i < list.length; i += 3) I.push(I[i] + 1, I[i + 2] + 1, I[i + 1] + 1);
        part.gone = true; recut();
        const m = shade(new THREE.Mesh(toGeometry({ pos: new Float32Array(P), nrm: new Float32Array(N), col: new Uint8Array(C), amat: new Uint8Array(A), rest: new Float32Array(Q), idx: new Uint16Array(I) }), mat));
        m.name = name; loose.push(m);
        return place(m, mid);
      },
      detachWheel(i) {
        const w = wheels[i];
        if (!w || !w.visible) return null;
        w.visible = false;
        root.updateWorldMatrix(true, true);
        const m = shade(new THREE.Mesh(w.geometry, mat));
        m.applyMatrix4(w.matrixWorld); m.updateMatrixWorld(true); m.name = WHEELS[i] || 'wheel'; loose.push(m);
        return m;
      },
      reset() {
        used = look.empty = false; model.hits = 0; body.geometry = shell(base, look, far.on); glass.fill(0); bent.fill(0); for (const k in frame) frame[k] = 0;
        for (const k in parts) { parts[k].gone = false; parts[k].hurt = 0; }
        // Burnt pieces still lying about keep their soot when the car comes back clean.
        if (loose.length && U.uChar.value.x > 0) { const old = makeMaterial(); live.delete(old); for (const k in U) { const v = U[k].value; old.userData[k].value = v.clone ? v.clone() : v; } for (const q of loose) q.material = old; }
        loose.length = 0; model.char(0); U.uBlur.value = 0; lastSpin = 0;
        for (const w of wheels) { w.visible = true; w.rotation.set(0, 0, 0); } fitWheels();
      },
      // Frees the private copy. Pieces still flying share the material, which costs nothing to leave behind.
      dispose() { if (own) own.geometry.dispose(); own = null; used = false; body.geometry = base.geometry; live.delete(mat); mat.dispose(); },
    };
    // Glass goes milky and crazed first, then drops out and leaves a dark opening.
    function paintGlass(g) {
      const gone = glass[g] === 2, { col, amat } = own, c = gone ? [22, 22, 24] : [176, 186, 188];
      for (let i = 0; i < base.pane.length; i++) if (base.pane[i] === g) {
        const k = i * 4, f = gone ? 1 : 0.72 + 0.28 * base.fold[k];
        col[k] = c[0] * f; col[k + 1] = c[1] * f; col[k + 2] = c[2] * f; col[k + 3] = gone ? 255 : 90;
        amat[k] = gone ? 255 : 120; amat[k + 1] = gone ? 255 : 30; amat[k + 3] = 0;
      }
    }
    // Structure. Every shift is a smooth function of where a point started, so panels that touch stay together. True if anything moved.
    function fold(k, px, py, pz, d) {
      const h = base.half, [z1, z0] = base.ends, belt = base.beltY, top = h.h - belt, up = (key, v, max) => { const was = frame[key]; frame[key] = clamp(was + v, -max, max); return frame[key] - was; };
      const roof = d.y < -0.5 && py > belt ? up('roof', k * 0.42 * -d.y, 0.56) : 0, lean = roof * d.x * 0.6;
      const nose = d.z < -0.45 && pz > z1 * 0.6 ? up('nose', k * 0.34, 0.52) : 0, tail = d.z > 0.45 && pz < z0 * 0.6 ? up('tail', k * 0.3, 0.46) : 0;
      const twist = nose || tail || roof ? up('twist', k * 0.075 * (px * (pz || 1) > 0 ? 1 : -1), 0.13) : 0, bend = Math.abs(d.x) > 0.6 ? up('bend', k * 0.17 * d.x, 0.26) : 0;
      if (!(roof || nose || tail || twist || bend)) return false;
      const P0 = base.pos, pos = own.pos, n = base.slot.length, lf = h.l - z1, lr = h.l + z0;
      for (let i = 0; i < n; i++) {
        const j = i * 3, x = P0[j], y = P0[j + 1], z = P0[j + 2], u = z / h.l; let ax = 0, ay = 0, az = 0;
        if (nose && z > z1) { const t = (z - z1) / lf, ridge = t < 0.45 ? t / 0.45 : Math.max(0, 1 - (t - 0.45) / 0.7); az -= nose * lf * t; ay += nose * ridge * (y > belt * 0.6 ? 0.44 : 0.08) * (1.15 - Math.abs(x) / h.w * 0.6); ax += nose * ridge * 0.16 * x; }
        if (tail && z < z0) { const t = (z0 - z) / lr, ridge = t < 0.5 ? t / 0.5 : Math.max(0, 1 - (t - 0.5) / 0.8); az += tail * lr * t; ay += tail * ridge * (y > belt * 0.6 ? 0.42 : 0.08); ax += tail * ridge * 0.14 * x; }
        if (roof && y > belt) { const t = (y - belt) / top; ay -= roof * (y - belt); ax += lean * t + x * roof * 0.3 * t * (1 - t); }
        if (twist) { ax -= twist * u * (y - belt * 0.5); ay += twist * u * x; }
        if (bend) { ax += bend * (0.75 - u * u * 1.5) * smooth(0.1, 0.5, y); }
        pos[j] += ax; pos[j + 1] = Math.max(frame.roof && y > belt ? belt + 0.3 * (y - belt) : 0.06, pos[j + 1] + ay); pos[j + 2] += az;   // the seats hold a crushed roof up
      }
      wheels.forEach((w, i) => { const f = base.wheels[i].front, a = (f ? nose : tail) || (Math.abs(bend) > 0 && base.wheels[i].at[0] * bend < 0 ? Math.abs(bend) : 0); if (a) bent[i] = clamp(bent[i] + a * (i % 2 ? -0.32 : 0.32), -0.17, 0.17); }); fitWheels();
      if (base.def.cab.open && !look.empty) { look.empty = true; recut(); }   // nobody is left sitting in a crushed open car
      if (frame.roof > 0.16) for (let g = 1; g < 5; g++) if (glass[g] < 2) glass[g] = frame.roof > 0.38 ? -2 : glass[g] ? glass[g] : -1;
      return true;
    }
    function place(m, at) {
      root.updateWorldMatrix(true, true);
      m.applyMatrix4(tmpM.copy(body.matrixWorld).multiply(new THREE.Matrix4().makeTranslation(at.x, at.y, at.z)));
      m.updateMatrixWorld(true);
      return m;
    }
    model.setLook(start); model.lights(0, 0, false);
    return model;
  }

  // Ordinary traffic: body and wheels in one mesh, one draw call per type. Colour each one with setColorAt.
  const merged = {};
  function instanced(id, max) {
    if (!merged[id]) {
      const base = pristine(id);
      const out = { pos: [], nrm: [], col: [], amat: [], idx: [] };
      const put = (g, at) => {
        const a = g.attributes, o = out.pos.length / 3;
        for (let i = 0; i < a.position.count; i++) out.pos.push(a.position.array[i * 3] + at[0], a.position.array[i * 3 + 1] + at[1], a.position.array[i * 3 + 2] + at[2]);
        for (const [k, n] of [['nrm', 'normal'], ['col', 'color'], ['amat', 'aMat']]) for (const v of a[n].array) out[k].push(v);
        for (const v of g.index.array) out.idx.push(v + o);
      };
      put(base.shell || base.geometry, [0, 0, 0]); for (const w of base.wheels) put(w.geometry, w.at);
      merged[id] = toGeometry({ pos: new Float32Array(out.pos), nrm: new Float32Array(out.nrm), col: new Uint8Array(out.col), amat: new Uint8Array(out.amat), idx: new Uint16Array(out.idx) });
    }
    // Each batch has its own indicator column beside the shared shape.
    const geo = new THREE.BufferGeometry(), blink = new THREE.InstancedBufferAttribute(new Float32Array(max), 1); blink.setUsage(THREE.DynamicDrawUsage);
    for (const k in merged[id].attributes) geo.setAttribute(k, merged[id].attributes[k]);
    geo.setAttribute('aBlink', blink); geo.setIndex(merged[id].index); geo.boundingSphere = merged[id].boundingSphere; geo.boundingBox = merged[id].boundingBox;
    const m = new THREE.InstancedMesh(geo, material, max);
    // Call once per car like setColorAt, with -1 left, 0 off, 1 right; the flashing is done here. Then set m.blink.needsUpdate = true.
    m.blink = blink; m.setBlinkAt = (i, side) => { blink.array[i] = flash(side); };
    m.name = id; m.castShadow = m.receiveShadow = true;
    m.frustumCulled = false;                // its bounds would be those of the first frame only
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < max; i++) m.setColorAt(i, white);
    m.count = 0;
    return m;
  }

  // Triangles for the budget: { body, wheels, total } in a given look, and `far` with model.detail(false).
  const triangles = (id, look) => {
    const b = pristine(id); if (b.shell) return { body: b.tris, wheels: b.wheelTris, total: b.tris + b.wheelTris, instanced: b.shell.index.count / 3 + b.wheelTris };
    const m = build(id, look), sum = () => [m.body, ...m.wheels].map(q => q.geometry.index.count / 3), near = sum(); m.detail(false); const far = sum(), add = a => a.reduce((t, v) => t + v, 0); m.dispose();
    return { body: near[0], wheels: add(near) - near[0], total: add(near), far: add(far) };
  };

  return { build, instanced, material, setEnvIntensity, triangles, ids: Object.keys(DEFS) };
})();
