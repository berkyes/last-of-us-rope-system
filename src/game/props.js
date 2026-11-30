// NOT USED AT RUNTIME. The recipe the generator and power panel were first built from (and the crate). The game now
// loads them as models made in Blender, assets/generator.glb and assets/panel.glb (assets/props.blend): edit those.
// (They were exported from what this file builds, so they look exactly the same.)
//
// Detailed props for the yard, built from primitives at load (no models to download): wooden crates, the generator,
// the power panel, plus the procedural textures they use (wood planks, seamless concrete, a warning sticker, gauge
// faces, a label). Each builder returns a THREE.Group whose origin is the prop's footprint centre on the floor (the
// power panel: the wall point behind its centre); level.js places them and keeps the plain collision boxes.
// Geometry that shares a material is merged per prop, so a crate is two draw calls, not twenty.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// ---------------------------------------------------------------- textures
// tileable value noise (period p cells across the texture), and a few octaves of it
const hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
function vnoise(u, v, p) {
  const x = u * p, y = v * p, xi = Math.floor(x), yi = Math.floor(y), tx = x - xi, ty = y - yi;
  const m = (k) => ((k % p) + p) % p;
  const a = hash(m(xi), m(yi)), b = hash(m(xi + 1), m(yi)), c = hash(m(xi), m(yi + 1)), d = hash(m(xi + 1), m(yi + 1));
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
function fbm(u, v, p0, oct) { let s = 0, w = 0.5, t = 0; for (let o = 0; o < oct; o++) { s += vnoise(u, v, p0 << o) * w; t += w; w *= 0.5; } return s / t; }
const dataTex = (data, S, srgb, renderer) => {
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;
  t.needsUpdate = true;
  return t;
};
// a normal map from a height field (tileable), strength k
function normalFrom(H, S, k) {
  const n = new Uint8Array(4 * S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const hx = (H[y * S + ((x + 1) % S)] - H[y * S + ((x - 1 + S) % S)]) * k, hy = (H[((y + 1) % S) * S + x] - H[((y - 1 + S) % S) * S + x]) * k;
    const l = Math.hypot(hx, hy, 1), o = 4 * (y * S + x);
    n[o] = Math.round((-hx / l * 0.5 + 0.5) * 255); n[o + 1] = Math.round((-hy / l * 0.5 + 0.5) * 255); n[o + 2] = Math.round((1 / l * 0.5 + 0.5) * 255); n[o + 3] = 255;
  }
  return n;
}

// Concrete for the blocks: perfectly seamless (every octave of the noise tiles), no grid, no frames. A slate-blue
// grey to fit the yard, with soft mottling, fine grain, a few darker stains and small pores.
export function concreteTexture(renderer, S = 512) {
  const col = new Uint8Array(4 * S * S), H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    const mott = fbm(u, v, 3, 4), grain = vnoise(u, v, 128) * 0.5 + vnoise(u, v, 256) * 0.5;
    const stain = Math.max(0, fbm(u + 0.37, v + 0.11, 2, 3) - 0.58) / 0.42;
    const pore = Math.max(0, vnoise(u, v, 160) - 0.9) / 0.1; // (small, soft, few)
    const k = 0.86 + 0.2 * (mott - 0.5) + 0.06 * (grain - 0.5) - 0.16 * stain - 0.08 * pore;
    const o = 4 * (y * S + x);
    col[o] = Math.round(Math.min(255, 96 * k)); col[o + 1] = Math.round(Math.min(255, 103 * k)); col[o + 2] = Math.round(Math.min(255, 136 * k)); col[o + 3] = 255;
    H[y * S + x] = 0.6 * grain + 0.6 * mott - 0.5 * pore;
  }
  return { map: dataTex(col, S, true, renderer), normalMap: dataTex(normalFrom(H, S, 1.0), S, false, renderer) };
}

// Wood planks: one texture repeat per metre, 5 planks across it, along u. Each plank its own tone, grain streaks
// along it, darker gaps between, the edges a little worn. Tileable.
export function woodTexture(renderer, S = 512) {
  const col = new Uint8Array(4 * S * S), H = new Float32Array(S * S), N = 5;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, row = Math.floor(v * N), f = v * N - row; // which plank, and where across it
    const tone = 0.82 + 0.3 * hash(row, 7);
    const grain = fbm(u, v + row * 0.13, 2, 3) * 0.5 + vnoise(u * 1, v * 1 + row * 0.31, 64) * 0.2 + vnoise(u, v, 512 >> 1) * 0.1;
    const streak = Math.pow(Math.abs(Math.sin((v * N * 9 + fbm(u, v, 4, 3) * 6) * Math.PI)), 6) * 0.25;
    const gap = f < 0.025 || f > 0.975 ? 1 : 0, edge = Math.min(f, 1 - f) < 0.07 ? 1 - Math.min(f, 1 - f) / 0.07 : 0;
    const knot = Math.max(0, 1 - Math.hypot((u * 3 + row * 0.37) % 1 - 0.5, (f - 0.5) * 0.6) / 0.06) * (hash(row, 3) > 0.5 ? 1 : 0);
    const k = (tone * (0.78 + 0.35 * grain) - streak - 0.25 * knot) * (1 - 0.18 * edge) * (gap ? 0.32 : 1);
    const o = 4 * (y * S + x);
    col[o] = Math.round(Math.min(255, 168 * k)); col[o + 1] = Math.round(Math.min(255, 124 * k)); col[o + 2] = Math.round(Math.min(255, 78 * k)); col[o + 3] = 255;
    H[y * S + x] = gap ? -1 : -0.6 * edge + 0.25 * grain - streak;
  }
  return { map: dataTex(col, S, true, renderer), normalMap: dataTex(normalFrom(H, S, 2.2), S, false, renderer) };
}

const canvasTex = (w, h, draw) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
};
// a high-voltage warning sticker: yellow triangle, black border, lightning bolt
const warningTex = () => canvasTex(128, 112, (g, w, h) => {
  g.clearRect(0, 0, w, h);
  g.beginPath(); g.moveTo(w / 2, 4); g.lineTo(w - 4, h - 4); g.lineTo(4, h - 4); g.closePath();
  g.fillStyle = '#111'; g.fill();
  g.beginPath(); g.moveTo(w / 2, 18); g.lineTo(w - 16, h - 11); g.lineTo(16, h - 11); g.closePath();
  g.fillStyle = '#ffcc22'; g.fill();
  g.beginPath(); g.moveTo(68, 34); g.lineTo(50, 70); g.lineTo(64, 70); g.lineTo(56, 96); g.lineTo(80, 58); g.lineTo(66, 58); g.lineTo(74, 34); g.closePath();
  g.fillStyle = '#111'; g.fill();
});
// a label plate's text: the font is made as big as fits inside the border, with a margin on every side
const labelTex = (text, bg, fg) => canvasTex(512, 128, (g, w, h) => {
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.strokeStyle = fg; g.lineWidth = 7; g.strokeRect(12, 12, w - 24, h - 24);
  let px = 64;
  const font = () => `bold ${px}px system-ui, sans-serif`;
  g.font = font();
  while (px > 10 && (g.measureText(text).width > w - 90 || px > h - 66)) { px -= 2; g.font = font(); }
  g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h / 2 + 2);
});
// a dial gauge's face
const gaugeTex = (red) => canvasTex(128, 128, (g, w) => {
  const c = w / 2;
  g.fillStyle = '#f2f0e8'; g.beginPath(); g.arc(c, c, c, 0, 7); g.fill();
  g.strokeStyle = '#222'; g.lineWidth = 3;
  for (let i = 0; i <= 10; i++) { const a = Math.PI * (0.75 + 1.5 * i / 10); g.beginPath(); g.moveTo(c + Math.cos(a) * 44, c + Math.sin(a) * 44); g.lineTo(c + Math.cos(a) * (i % 5 ? 52 : 56), c + Math.sin(a) * (i % 5 ? 52 : 56)); g.stroke(); }
  if (red) { g.strokeStyle = '#d22'; g.lineWidth = 6; g.beginPath(); g.arc(c, c, 52, Math.PI * 1.95, Math.PI * 2.25); g.stroke(); }
  const a = Math.PI * (0.75 + 1.5 * (red ? 0.35 : 0.62));
  g.strokeStyle = '#c11'; g.lineWidth = 4; g.beginPath(); g.moveTo(c, c); g.lineTo(c + Math.cos(a) * 46, c + Math.sin(a) * 46); g.stroke();
  g.fillStyle = '#222'; g.beginPath(); g.arc(c, c, 7, 0, 7); g.fill();
});

// ---------------------------------------------------------------- geometry helpers
// a box whose UVs are in metres (tile m per texture repeat), u along its longest horizontal side on the side faces
function boxUV(w, h, d, tile = 1) {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv, dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) { const i = f * 4 + k; uv.setXY(i, uv.getX(i) * dims[f][0] / tile, uv.getY(i) * dims[f][1] / tile); }
  return g;
}
const place = (geo, x, y, z, rx = 0, ry = 0, rz = 0) => {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z);
  return geo.applyMatrix4(m);
};
// a beam `len` long along X, t1 high and t2 deep, with its wood grain along its length
const beam = (len, t1, t2) => boxUV(len, t1, t2, 1);
const cyl = (r, h, seg = 16, r2 = r) => new THREE.CylinderGeometry(r, r2, h, seg);
const mesh = (geos, mat, shadow = true) => {
  const m = new THREE.Mesh(Array.isArray(geos) ? mergeGeometries(geos.map((g) => (g.index ? g.toNonIndexed() : g))) : geos, mat);
  m.castShadow = shadow; m.receiveShadow = true;
  return m;
};

// ---------------------------------------------------------------- crate
// A wooden crate w x d x h: plank boxes inside a frame of battens on every edge, a diagonal brace on each side and
// boards across the top. All inside its w x d x h box (its collider).
export function makeCrate(w, d, h, mats) {
  const g = new THREE.Group(), T = Math.min(0.08, Math.min(w, d, h) * 0.09), t = 0.025; // batten width, plank inset
  g.add(mesh(boxUV(w - 2 * t, h - 2 * t, d - 2 * t, 1).translate(0, h / 2, 0), mats.planks));
  const fr = [];
  const hw = w / 2 - T / 2, hd = d / 2 - T / 2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) fr.push(place(beam(h, T, T), sx * hw, h / 2, sz * hd, 0, 0, Math.PI / 2)); // uprights
  for (const y of [T / 2, h - T / 2]) {
    for (const sz of [-1, 1]) fr.push(place(beam(w - 2 * T, T, T), 0, y, sz * hd));
    for (const sx of [-1, 1]) fr.push(place(beam(d - 2 * T, T, T), sx * hw, y, 0, 0, Math.PI / 2, 0));
  }
  // diagonal braces on the four sides (on the planks, inside the frame), and the middle board across the top
  const brace = (L, H, at) => { const len = Math.hypot(L, H), a = Math.atan2(H, L); return { len, a, at }; };
  for (const sz of [-1, 1]) { const b = brace(w - 2 * T, h - 2 * T); fr.push(place(beam(b.len - T * 0.6, T * 0.85, 0.022), 0, h / 2, sz * (d / 2 - t + 0.011), 0, 0, sz * b.a)); }
  for (const sx of [-1, 1]) { const b = brace(d - 2 * T, h - 2 * T); fr.push(place(beam(b.len - T * 0.6, T * 0.85, 0.022), sx * (w / 2 - t + 0.011), h / 2, 0, 0, Math.PI / 2, -sx * b.a)); }
  fr.push(place(beam(w - 2 * T, 0.022, T * 1.2), 0, h - t + 0.011, 0));
  g.add(mesh(fr, mats.battens));
  // nail heads at the frame's corners (one small mesh)
  const nails = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) for (const y of [T / 2, h - T / 2]) {
    nails.push(place(cyl(0.007, 0.006, 6), sx * (w / 2 + 0.002), y, sz * (d / 2 - T / 2), 0, 0, Math.PI / 2));
    nails.push(place(cyl(0.007, 0.006, 6), sx * (w / 2 - T / 2), y, sz * (d / 2 + 0.002), Math.PI / 2, 0, 0));
  }
  g.add(mesh(nails, mats.nail, false));
  return g;
}

// ---------------------------------------------------------------- generator
// An enclosed generator set on a steel skid, 1.84 x 1.0 x 1.1 m (inside its 1.9 x 1.05 x 1.15 collider): a painted
// housing with rounded edges, louvred vents and access doors on both long sides, a control panel and the cable
// outlet on its east end (+X: the cable comes out of the outlet at `outlet`), an exhaust with a rain cap, a fuel
// cap and a lifting eye on top, warning labels.
export function makeGenerator(mats) {
  const g = new THREE.Group(), L = 1.84, D = 1.0, Y0 = 0.1, Y1 = 1.1, HH = Y1 - Y0;
  // skid: two rails, cross members, rubber feet
  const skid = [];
  for (const sz of [-1, 1]) skid.push(place(boxUV(L + 0.04, 0.09, 0.1), 0, 0.055, sz * 0.42));
  for (const x of [-0.75, 0, 0.75]) skid.push(place(boxUV(0.08, 0.06, 0.84), x, 0.07, 0));
  g.add(mesh(skid, mats.steel));
  const feet = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) feet.push(place(cyl(0.05, 0.012, 12), sx * 0.82, 0.006, sz * 0.42));
  g.add(mesh(feet, mats.rubber));
  // the housing
  const body = new THREE.Mesh(new RoundedBoxGeometry(L, HH, D, 3, 0.045), mats.paint);
  body.position.y = Y0 + HH / 2; body.castShadow = body.receiveShadow = true; g.add(body);
  // a dark band round the base, and the roof panel standing a little proud
  const trim = [place(boxUV(L + 0.01, 0.07, D + 0.01), 0, Y0 + 0.035, 0)];
  g.add(mesh(trim, mats.dark));
  const roof = new THREE.Mesh(new RoundedBoxGeometry(L - 0.12, 0.04, D - 0.12, 2, 0.015), mats.paint);
  roof.position.y = Y1 + 0.005; roof.castShadow = true; g.add(roof);
  // on each long side (+Z / -Z): two access doors (seams, chrome handles), a louvred vent at the engine end
  const seams = [], handles = [], slats = [], vents = [];
  for (const sz of [-1, 1]) {
    const z = sz * (D / 2 + 0.002);
    for (const x0 of [-0.1, 0.78]) { // door outlines: four thin dark strips each
      const x1 = x0 - 0.78, cx = (x0 + x1) / 2, yA = Y0 + 0.14, yB = Y1 - 0.08;
      seams.push(place(boxUV(0.78, 0.008, 0.004), cx, yA, z), place(boxUV(0.78, 0.008, 0.004), cx, yB, z));
      seams.push(place(boxUV(0.008, yB - yA, 0.004), x0, (yA + yB) / 2, z), place(boxUV(0.008, yB - yA, 0.004), x1, (yA + yB) / 2, z));
      handles.push(place(boxUV(0.12, 0.025, 0.03), x0 - 0.1, Y0 + 0.55, z + sz * 0.012), place(boxUV(0.02, 0.04, 0.02), x0 - 0.06, Y0 + 0.55, z + sz * 0.005), place(boxUV(0.02, 0.04, 0.02), x0 - 0.14, Y0 + 0.55, z + sz * 0.005));
    }
    // the vent: a dark recess with slats tilted down
    vents.push(place(boxUV(0.46, 0.42, 0.012), 0.36, Y0 + 0.52, sz * (D / 2 - 0.001)));
    for (let i = 0; i < 8; i++) slats.push(place(boxUV(0.44, 0.035, 0.012), 0.36, Y0 + 0.34 + i * 0.05, sz * (D / 2 + 0.006), sz * 0.6, 0, 0));
  }
  g.add(mesh(seams, mats.dark, false), mesh(handles, mats.chrome), mesh(vents, mats.black, false), mesh(slats, mats.paint));
  // warning labels on both long sides
  const warn = new THREE.MeshStandardMaterial({ name: 'warning', map: warningTex(), transparent: true, alphaTest: 0.3, roughness: 0.6 });
  for (const sz of [-1, 1]) { const s = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.14), warn); s.position.set(-0.5, Y0 + 0.75, sz * (D / 2 + 0.004)); s.rotation.y = sz > 0 ? 0 : Math.PI; g.add(s); }
  const lbl = new THREE.MeshStandardMaterial({ name: 'labelGen', map: labelTex('POWER GEN 20kVA', '#1d2129', '#ffcc22'), roughness: 0.5 });
  for (const sz of [-1, 1]) { const s = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.09), lbl); s.position.set(-0.52, Y0 + 0.42, sz * (D / 2 + 0.004)); s.rotation.y = sz > 0 ? 0 : Math.PI; g.add(s); }
  // the control panel on the east end (+X), above the outlet: a dark recessed plate, two gauges, switches, a red
  // emergency stop with a yellow collar, an hour meter
  const ex = L / 2 + 0.002;
  const plate = new THREE.Mesh(boxUV(0.012, 0.34, 0.72), mats.black); plate.position.set(ex, Y0 + 0.76, 0); g.add(plate);
  const faceX = ex + 0.006;
  for (const [z, red] of [[-0.22, false], [-0.06, true]]) {
    const bez = new THREE.Mesh(cyl(0.062, 0.025, 20), mats.chrome); bez.rotation.z = Math.PI / 2; bez.position.set(faceX + 0.012, Y0 + 0.8, z); g.add(bez);
    const face = new THREE.Mesh(new THREE.CircleGeometry(0.052, 24), new THREE.MeshStandardMaterial({ name: red ? 'gaugeRed' : 'gauge', map: gaugeTex(red), roughness: 0.3 }));
    face.rotation.y = Math.PI / 2; face.position.set(faceX + 0.026, Y0 + 0.8, z); g.add(face);
  }
  const sw = [];
  for (const z of [0.08, 0.14, 0.2]) { sw.push(place(boxUV(0.02, 0.05, 0.035), faceX + 0.01, Y0 + 0.66, z)); sw.push(place(boxUV(0.03, 0.012, 0.012), faceX + 0.03, Y0 + 0.675, z, 0, 0, 0.5)); }
  g.add(mesh(sw, mats.chrome));
  const meter = new THREE.Mesh(boxUV(0.02, 0.05, 0.1), mats.dark); meter.position.set(faceX + 0.01, Y0 + 0.86, 0.15); g.add(meter);
  const collar = new THREE.Mesh(cyl(0.05, 0.02, 20), mats.yellow); collar.rotation.z = Math.PI / 2; collar.position.set(faceX + 0.01, Y0 + 0.8, 0.27); g.add(collar);
  const stop = new THREE.Mesh(cyl(0.035, 0.035, 20, 0.03), mats.red); stop.rotation.z = -Math.PI / 2; stop.position.set(faceX + 0.035, Y0 + 0.8, 0.27); g.add(stop);
  // the cable outlet (the cable is fixed at local (1.0, 0.55, 0)): a yellow plate, a black rubber gland
  const out = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.26, 0.26, 2, 0.012), mats.yellow); out.position.set(L / 2 + 0.02, 0.55, 0); out.castShadow = true; g.add(out);
  const gland = new THREE.Mesh(cyl(0.045, 0.05, 16, 0.035), mats.rubber); gland.rotation.z = -Math.PI / 2; gland.position.set(L / 2 + 0.065, 0.55, 0); g.add(gland);
  const bolts = [];
  for (const sy of [-1, 1]) for (const sz of [-1, 1]) bolts.push(place(cyl(0.012, 0.012, 8), L / 2 + 0.048, 0.55 + sy * 0.1, sz * 0.1, 0, 0, Math.PI / 2));
  g.add(mesh(bolts, mats.chrome, false));
  // on top: the exhaust (a muffler box, a pipe and a rain cap), a fuel cap, a lifting eye
  const muff = new THREE.Mesh(cyl(0.1, 0.36, 18), mats.steel); muff.rotation.z = Math.PI / 2; muff.position.set(-0.55, Y1 + 0.1, -0.2); muff.castShadow = true; g.add(muff);
  const pipe = new THREE.Mesh(cyl(0.035, 0.32, 14), mats.steel); pipe.position.set(-0.42, Y1 + 0.3, -0.2); pipe.castShadow = true; g.add(pipe);
  const cap = new THREE.Mesh(cyl(0.05, 0.012, 14), mats.dark); cap.position.set(-0.42, Y1 + 0.47, -0.2); cap.rotation.x = 0.5; g.add(cap);
  const fuel = new THREE.Mesh(cyl(0.05, 0.04, 18), mats.dark); fuel.position.set(0.5, Y1 + 0.045, 0.25); g.add(fuel);
  const fuelRing = new THREE.Mesh(cyl(0.06, 0.012, 18), mats.chrome); fuelRing.position.set(0.5, Y1 + 0.03, 0.25); g.add(fuelRing);
  const eye = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.014, 8, 20), mats.steel); eye.position.set(0.05, Y1 + 0.085, 0); eye.castShadow = true; g.add(eye);
  const eyeBase = new THREE.Mesh(boxUV(0.12, 0.03, 0.06), mats.steel); eyeBase.position.set(0.05, Y1 + 0.035, 0); g.add(eyeBase);
  return g;
}

// ---------------------------------------------------------------- power panel
// An electrical cabinet on the wall, w x h x dep (its back on the wall at z = 0, its centre at y = 0): a painted
// body with rounded edges, a door standing a little proud of it with a shadow gap, hinges, a latch handle with a
// lock, vent slots, a warning sticker, a label plate, a status lamp bezel, an industrial socket (yellow housing,
// recessed face with three pins' holes, its lid flipped up) at `socketAt` (local), conduit pipes into the wall
// above and below. The body and the door use `mats.body` (the panel's glowing material).
export function makePanel(w, h, dep, socketAt, lampAt, wallTop, floorY, mats) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new RoundedBoxGeometry(w, h, dep - 0.012, 3, 0.02), mats.body);
  body.position.z = (dep - 0.012) / 2; body.castShadow = body.receiveShadow = true; g.add(body);
  const zF = dep - 0.012; // the body's front
  // the door: a thin panel standing proud, with a dark gap round it
  const gap = new THREE.Mesh(boxUV(w - 0.05, h - 0.05, 0.004), mats.black); gap.position.z = zF + 0.001; g.add(gap);
  const door = new THREE.Mesh(new RoundedBoxGeometry(w - 0.066, h - 0.066, 0.012, 2, 0.004), mats.body); door.position.z = zF + 0.006; door.castShadow = true; g.add(door);
  const zD = zF + 0.012; // the door's front
  // hinges (left), the latch (right)
  const hw = [];
  for (const y of [-h / 2 + 0.12, h / 2 - 0.12]) hw.push(place(cyl(0.011, 0.07, 10), -w / 2 + 0.012, y, zD - 0.002));
  hw.push(place(boxUV(0.026, 0.13, 0.016), w / 2 - 0.05, -0.02, zD + 0.008), place(boxUV(0.018, 0.05, 0.014), w / 2 - 0.05, -0.06, zD + 0.022));
  g.add(mesh(hw, mats.steel));
  const lock = new THREE.Mesh(cyl(0.012, 0.012, 12), mats.chrome); lock.rotation.x = Math.PI / 2; lock.position.set(w / 2 - 0.05, 0.07, zD + 0.006); g.add(lock);
  // vent slots near the bottom of the door
  const slots = [];
  for (let i = 0; i < 6; i++) slots.push(place(boxUV(0.035, 0.006, 0.003), -0.13 + i * 0.05, -h / 2 + 0.07, zD + 0.001));
  for (let i = 0; i < 6; i++) slots.push(place(boxUV(0.035, 0.006, 0.003), -0.13 + i * 0.05, -h / 2 + 0.095, zD + 0.001));
  g.add(mesh(slots, mats.black, false));
  // sticker and label
  const warn = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.095), new THREE.MeshStandardMaterial({ name: 'warning', map: warningTex(), transparent: true, alphaTest: 0.3, roughness: 0.6 }));
  warn.position.set(-0.15, -0.13, zD + 0.001); g.add(warn);
  const lbl = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.065), new THREE.MeshStandardMaterial({ name: 'labelPanel', map: labelTex('MAIN POWER', '#f2f0e8', '#1d2129'), roughness: 0.5 }));
  lbl.position.set(0.04, h / 2 - 0.085, zD + 0.001); g.add(lbl);
  // the status lamp's bezel (the lamp itself is level.js's, so it can blink)
  const bez = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.012, 8, 24), mats.chrome); bez.position.set(lampAt.x, lampAt.y, zD + 0.006); g.add(bez);
  // the socket: a yellow housing, a dark recessed face, three pin holes, the lid flipped up above it
  const S = socketAt;
  const hous = new THREE.Mesh(new RoundedBoxGeometry(0.17, 0.17, 0.05, 2, 0.015), mats.yellow); hous.position.set(S.x, S.y, zD + 0.025); hous.castShadow = true; g.add(hous);
  const face = new THREE.Mesh(cyl(0.055, 0.01, 24), mats.dark); face.rotation.x = Math.PI / 2; face.position.set(S.x, S.y, zD + 0.048); g.add(face);
  const holes = [];
  for (let k = 0; k < 3; k++) { const a = Math.PI / 2 + (k * 2 * Math.PI) / 3; holes.push(place(cyl(0.009, 0.004, 8), S.x + Math.cos(a) * 0.028, S.y + Math.sin(a) * 0.028, zD + 0.053, Math.PI / 2, 0, 0)); }
  g.add(mesh(holes, mats.black, false));
  const lid = new THREE.Mesh(new RoundedBoxGeometry(0.15, 0.13, 0.014, 2, 0.006), mats.yellow);
  lid.geometry.translate(0, 0.065, 0); lid.position.set(S.x, S.y + 0.085, zD + 0.05); lid.rotation.x = -1.15; lid.castShadow = true; g.add(lid);
  // conduits: one up the wall to the roof, one down to the floor, with clamps
  const pipes = [], clamps = [];
  const up = wallTop - h / 2, down = -h / 2 - floorY;
  pipes.push(place(cyl(0.024, up, 12), 0.18, h / 2 + up / 2, 0.035), place(cyl(0.024, down, 12), -0.18, -h / 2 - down / 2, 0.035));
  for (const y of [h / 2 + 0.25, h / 2 + 0.8]) clamps.push(place(boxUV(0.07, 0.025, 0.05), 0.18, y, 0.03));
  for (const y of [-h / 2 - 0.3]) clamps.push(place(boxUV(0.07, 0.025, 0.05), -0.18, y, 0.03));
  g.add(mesh(pipes, mats.steel), mesh(clamps, mats.dark));
  return g;
}
