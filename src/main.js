import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createPanel } from './panel.js';
import { RopeSim } from './rope.js';
import { RopeMesh, makeRopeTextures } from './ropeMesh.js';

const params = new URLSearchParams(location.search);

// ------------------------------------------------------------------ tunables
const isPhone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const Q = { level: ['high', 'low'].includes(params.get('quality')) ? params.get('quality') : (isPhone ? 'low' : 'high') };
// rope + physics settings (panel)
const ROPE = { segments: Q.level === 'low' ? 60 : 80, radius: 0.03, mass: 0.5, weight: 0, color: '#d2a45c', twist: 1.0, rough: 0.8, points: 'off' };
const PHYS = { gravity: 9.81, damping: 0.15, friction: 0.5, self: 'on', timeScale: 1 };
const METHODS = {
  xpbd: { substeps: Q.level === 'low' ? 20 : 30, compliance: 1e-8, bendCompliance: 0.02, tethers: 'on' },
  pbd: { iters: 15, stiffness: 1, bendStiffness: 0.1 },
  spring: { substeps: 80, k: 2e4, kd: 2, kb: 20 },
};
let method = ['xpbd', 'pbd', 'spring'].includes(params.get('method')) ? params.get('method') : 'xpbd';
const METHOD_LABEL = { xpbd: 'XPBD', pbd: 'PBD (Verlet)', spring: 'Mass-spring' };

// render on demand (as in Boolean): a frame is drawn only when something changed. The simulation keeps the scene
// awake while the rope moves, and falls asleep once it has come to rest (the readout then shows `idle`).
const RD = { dirty: true, shadows: true };
function invalidate(shadows = true) { RD.dirty = true; if (shadows) RD.shadows = true; }
const SIM = { awake: true, quiet: 0, paused: false, ms: 0, stretch: 0, exploded: -1e9 };
function wake() { SIM.awake = true; SIM.quiet = 0; invalidate(); }
const GROUND_BASE = 8, GROUND_SCALE = 10, GROUND_SIZE = GROUND_BASE * GROUND_SCALE;

// ------------------------------------------------------------------ renderer / scene (same setup as Boolean / Cloth_Sim)
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const BASE_PR = Math.min(devicePixelRatio, isPhone ? 1.25 : 2);
const RES = { scale: 1, applied: 1, min: 0.5, lastInput: -1e9, pointerDown: false, ema: 1 / 60, nextAdjust: 0 };
renderer.setPixelRatio(BASE_PR);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.LinearToneMapping;
renderer.toneMappingExposure = 1;
renderer.shadowMap.enabled = true;
renderer.shadowMap.autoUpdate = false; // see RD.shadows
renderer.shadowMap.type = Q.level === 'low' ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const BG = 0x1b1e2b;
const scene = new THREE.Scene();
scene.background = new THREE.Color(BG);
scene.fog = new THREE.Fog(BG, 14, 28);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.add(new THREE.HemisphereLight(0xdfe6ff, 0x2a2d3a, 0.7));
const sun = new THREE.DirectionalLight(0xffffff, 2.4);
sun.castShadow = true;
const SHADOW = Q.level === 'low' ? 1024 : 2048;
sun.shadow.mapSize.set(SHADOW, SHADOW);
Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 0.1, far: 30 });
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.02;
const L = { x: 0.2, y: 5.9, z: 6.3, intensity: 2.4, envRotation: 253, envIntensity: 0.44 };
sun.target.position.set(0, 1.2, 0);
scene.add(sun, sun.target);
function applyLight() {
  invalidate();
  sun.position.set(L.x, L.y, L.z).add(sun.target.position);
  sun.intensity = L.intensity;
  sun.shadow.camera.updateProjectionMatrix();
  scene.environmentRotation.set(0, THREE.MathUtils.degToRad(L.envRotation), 0);
  scene.environmentIntensity = L.envIntensity;
}
applyLight();

const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 60);
camera.position.set(1.6, 2.9, 7.0);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.target.set(0, 1.6, 0);
orbit.enableDamping = true;
orbit.dampingFactor = 0.1;
orbit.minDistance = 1;
orbit.maxDistance = 16;
orbit.maxPolarAngle = Math.PI * 0.495;

const hud = document.getElementById('hud');

// ------------------------------------------------------------------ assets
const loader = new THREE.TextureLoader();
const tx = (f, srgb) => loader.loadAsync(f).then((t) => {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
});
const [groundTex] = await Promise.all([tx('assets/ground.png', true)]);
document.getElementById('loading').remove();

const groundMat = new THREE.MeshLambertMaterial({ map: groundTex });
groundMat.color.setRGB(2.4, 2.5, 2.62, THREE.LinearSRGBColorSpace);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE), groundMat);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
groundTex.repeat.set(4 * GROUND_SCALE, 4 * GROUND_SCALE);

// ------------------------------------------------------------------ rope
const ropeTex = makeRopeTextures(256);
ropeTex.map.anisotropy = ropeTex.normalMap.anisotropy = renderer.capabilities.getMaxAnisotropy();
const ropeMat = new THREE.MeshStandardMaterial({
  color: ROPE.color, map: ropeTex.map, normalMap: ropeTex.normalMap, normalScale: new THREE.Vector2(1, 1),
  roughness: ROPE.rough, metalness: 0,
});
const ropeMesh = new RopeMesh(ropeMat, Q.level === 'low' ? { radial: 8, sub: 2 } : { radial: 12, sub: 3 });
scene.add(ropeMesh.mesh);
// end caps (half hidden in the tube, they round the cut ends)
const capGeo = new THREE.SphereGeometry(1, 16, 10);
const caps = [new THREE.Mesh(capGeo, ropeMat), new THREE.Mesh(capGeo, ropeMat)];
for (const c of caps) { c.castShadow = c.receiveShadow = true; scene.add(c); }
// debug: the particles
const dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xffd34d, size: 5, sizeAttenuation: false, depthTest: false }));
dots.renderOrder = 2;
dots.frustumCulled = false;
scene.add(dots);

const metal = new THREE.MeshStandardMaterial({ color: 0x8a8f9c, metalness: 0.9, roughness: 0.28 });
// anchors: where the rope is pinned (click one to move it with the gizmo)
const anchorGeo = new THREE.SphereGeometry(0.07, 24, 16);
const anchors = { A: new THREE.Mesh(anchorGeo, metal), B: new THREE.Mesh(anchorGeo, metal) };
for (const a of Object.values(anchors)) { a.castShadow = true; scene.add(a); }
// the end weight (a steel ball on the free end)
const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), metal);
ball.castShadow = ball.receiveShadow = true;
scene.add(ball);
const ballRadius = (kg) => 0.1 * Math.cbrt(kg / 2);

// ------------------------------------------------------------------ obstacle (kinematic, moved with the gizmo)
// size = overall scale; kx/ky/kz = stretch along its own axes. sphere: radius 0.5·size (stays round);
// box: 1 × 1 × 1 · size · k; bar: a capsule along its own X, length 1.8·size·kx, radius 0.09·size·(ky+kz)/2.
const OBS = { shape: 'sphere', x: 0, y: 1, z: 0, rx: 0, ry: 0, rz: 0, size: 1, kx: 1, ky: 1, kz: 1 };
const obsMat = new THREE.MeshStandardMaterial({ color: 0xd9d4c7, roughness: 0.5, metalness: 0 });
const obs = new THREE.Group();
scene.add(obs);
const obsMeshes = {
  sphere: new THREE.Mesh(new THREE.SphereGeometry(0.5, 64, 40), obsMat),
  cube: new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), obsMat),
  bar: new THREE.Mesh(new THREE.BufferGeometry(), obsMat),
};
for (const m of Object.values(obsMeshes)) { m.castShadow = m.receiveShadow = true; obs.add(m); }
const barDims = () => ({ hl: 0.9 * OBS.size * OBS.kx, r: 0.09 * OBS.size * (OBS.ky + OBS.kz) / 2 });
let barKey = '';
const _q = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _v = new THREE.Vector3();
function applyObstacle() {
  wake();
  if (OBS.shape === 'sphere') OBS.kx = OBS.ky = OBS.kz = 1;
  obs.position.set(OBS.x, OBS.y, OBS.z);
  obs.rotation.set(THREE.MathUtils.degToRad(OBS.rx), THREE.MathUtils.degToRad(OBS.ry), THREE.MathUtils.degToRad(OBS.rz));
  obs.scale.set(OBS.size * OBS.kx, OBS.size * OBS.ky, OBS.size * OBS.kz);
  obs.visible = OBS.shape !== 'none';
  for (const [k, m] of Object.entries(obsMeshes)) m.visible = k === OBS.shape;
  if (OBS.shape === 'bar') {
    // the capsule is rebuilt at its real size and counter-scaled, so its round ends never squash
    const { hl, r } = barDims(), key = `${hl.toFixed(4)},${r.toFixed(4)}`;
    if (key !== barKey) {
      barKey = key;
      obsMeshes.bar.geometry.dispose();
      obsMeshes.bar.geometry = new THREE.CapsuleGeometry(r, 2 * hl, 12, 32).rotateZ(Math.PI / 2);
    }
    obsMeshes.bar.scale.set(1 / obs.scale.x, 1 / obs.scale.y, 1 / obs.scale.z);
  }
  _q.copy(obs.quaternion); _qi.copy(_q).invert();
  document.querySelectorAll('#obstacles button').forEach((b) => b.classList.toggle('on', b.dataset.obs === OBS.shape));
}
// signed distance (world) + outward normal, for the rope's collision pass
const obstacleSdf = {
  sdf(x, y, z, n) {
    _v.set(x - OBS.x, y - OBS.y, z - OBS.z).applyQuaternion(_qi); // obstacle-local
    let d, lx, ly, lz;
    if (OBS.shape === 'sphere') {
      const l = _v.length() || 1e-9;
      d = l - 0.5 * OBS.size; lx = _v.x / l; ly = _v.y / l; lz = _v.z / l;
    } else if (OBS.shape === 'bar') {
      const { hl, r } = barDims();
      const cx = Math.max(-hl, Math.min(hl, _v.x));
      const ex = _v.x - cx, l = Math.hypot(ex, _v.y, _v.z) || 1e-9;
      d = l - r; lx = ex / l; ly = _v.y / l; lz = _v.z / l;
    } else { // box
      const bx = 0.5 * OBS.size * OBS.kx, by = 0.5 * OBS.size * OBS.ky, bz = 0.5 * OBS.size * OBS.kz;
      const qx = Math.abs(_v.x) - bx, qy = Math.abs(_v.y) - by, qz = Math.abs(_v.z) - bz;
      const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
      const out = Math.hypot(ox, oy, oz);
      if (out > 0) { d = out; lx = ox / out * Math.sign(_v.x); ly = oy / out * Math.sign(_v.y); lz = oz / out * Math.sign(_v.z); }
      else { // inside: out along the nearest face
        d = Math.max(qx, qy, qz); lx = ly = lz = 0;
        if (qx >= qy && qx >= qz) lx = Math.sign(_v.x) || 1; else if (qy >= qz) ly = Math.sign(_v.y) || 1; else lz = Math.sign(_v.z) || 1;
      }
    }
    _v.set(lx, ly, lz).applyQuaternion(_q);
    n[0] = _v.x; n[1] = _v.y; n[2] = _v.z;
    return d;
  },
};

// ------------------------------------------------------------------ scenes
// A / B: anchor positions (null = that end is free). curve(t, S, L) is the rope's start shape for t in 0..1; the
// particles are placed along it by ARC LENGTH, exactly `rest` apart, so the rope starts at rest. (A start shape that
// is even 10 % compressed is straightened by the solver within one frame and whips the ends around at ~10 m/s.)
// center: the curve is longer than the rope and the rope takes its middle part.
const deg = THREE.MathUtils.degToRad;
const lineCurve = (dir) => (t, S, L) => [S.A[0] + dir[0] * t * L, S.A[1] + dir[1] * t * L, S.A[2] + dir[2] * t * L];
const SCENES = {
  hang: {
    length: 4, weight: 0, A: [-1.3, 3.0, 0], B: null, gizmo: 'A',
    obstacle: { shape: 'sphere', x: 0.6, y: 1.05, z: 0.1, rx: 0, ry: 0, rz: 0, size: 1, kx: 1, ky: 1, kz: 1 },
    curve: lineCurve([1, 0, 0]),
  },
  bridge: {
    length: 4.0, weight: 0, A: [-1.4, 2.5, 0], B: [1.4, 2.5, 0], gizmo: 'B',
    obstacle: { shape: 'sphere', x: 0, y: 1.05, z: 0, rx: 0, ry: 0, rz: 0, size: 0.9, kx: 1, ky: 1, kz: 1 },
    curve: (t, S, L) => { // a parabola from A to B sagging straight down, its sag solved so its length is L
      const para = (sag) => (u) => [S.A[0] + (S.B[0] - S.A[0]) * u, S.A[1] + (S.B[1] - S.A[1]) * u - 4 * sag * u * (1 - u), S.A[2] + (S.B[2] - S.A[2]) * u];
      const key = `${S.A}|${S.B}|${L}`;
      if (S._key !== key) {
        let lo = 0, hi = L;
        for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (curveLength(para(m)) < L) lo = m; else hi = m; }
        S._key = key; S._sag = lo;
      }
      return para(S._sag)(t);
    },
  },
  pendulum: {
    length: 2.4, weight: 6, A: [0, 3.5, 0], B: null, gizmo: 'A',
    obstacle: { shape: 'bar', x: 0.45, y: 2.35, z: 0, rx: 0, ry: 90, rz: 0, size: 1, kx: 1, ky: 1, kz: 1 },
    curve: lineCurve([Math.sin(deg(-80)), -Math.cos(deg(-80)), 0]),
  },
  drape: {
    length: 6, weight: 0, A: null, B: null, gizmo: 'obstacle', center: true,
    obstacle: { shape: 'cube', x: 0, y: 0.315, z: 0, rx: 0, ry: 25, rz: 0, size: 0.9, kx: 1.4, ky: 0.7, kz: 1 },
    curve: (t, S, L) => { const x = (t - 0.5) * L; return [x, 0.95, 0.3 * Math.sin(x * 1.6)]; }, // a gentle S over the box
  },
};
const CURVE_N = 2000;
function curveLength(f) {
  let len = 0, p = f(0);
  for (let k = 1; k <= CURVE_N; k++) { const q = f(k / CURVE_N); len += Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]); p = q; }
  return len;
}
// n points along the curve, `rest` apart by arc length (past its end: straight on along the last direction)
function sampleByArc(f, n, rest, center) {
  const P = [], cum = [0];
  for (let k = 0; k <= CURVE_N; k++) {
    P.push(f(k / CURVE_N));
    if (k) cum.push(cum[k - 1] + Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1], P[k][2] - P[k - 1][2]));
  }
  const s0 = center ? Math.max(0, (cum[CURVE_N] - rest * (n - 1)) / 2) : 0;
  const out = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const s = s0 + i * rest;
    while (j < CURVE_N - 1 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j] || 1e-9, t = (s - cum[j]) / seg; // t > 1 past the end: extrapolates
    out.push([0, 1, 2].map((c) => P[j][c] + (P[j + 1][c] - P[j][c]) * t));
  }
  return out;
}
let sceneName = SCENES[params.get('scene')] ? params.get('scene') : 'hang';
let LEN = SCENES[sceneName].length;

const sim = new RopeSim();
let pins = []; // [{ i, obj }]
const grab = { i: -1, target: new THREE.Vector3(), plane: new THREE.Plane(), saved: 0 };

function loadScene(name) {
  const S = SCENES[name];
  sceneName = name;
  LEN = S.length;
  ROPE.weight = S.weight;
  panel.setValues('Rope', { weight: ROPE.weight });
  Object.assign(OBS, S.obstacle);
  barKey = '';
  applyObstacle();
  anchors.A.visible = !!S.A; anchors.B.visible = !!S.B;
  if (S.A) anchors.A.position.set(...S.A);
  if (S.B) anchors.B.position.set(...S.B);
  buildRope();
  select(S.gizmo);
  document.querySelectorAll('#scenes button').forEach((b) => b.classList.toggle('on', b.dataset.scene === name));
}
function buildRope() {
  const S = SCENES[sceneName], n = Math.round(ROPE.segments) + 1;
  // anchors may have been moved with the gizmo: start from where they are now
  const Sx = { ...S, A: S.A && anchors.A.position.toArray(), B: S.B && anchors.B.position.toArray() };
  if (S.B) { // keep the catenary's span if the rope is too short for the anchors
    const span = anchors.A.position.distanceTo(anchors.B.position);
    if (span > LEN * 0.98) { LEN = span / 0.98; }
  }
  const restN = LEN / (n - 1);
  const pts = sampleByArc((t) => S.curve(t, Sx, LEN), n, restN, S.center);
  if (S.B) { pts[0] = Sx.A; pts[n - 1] = Sx.B; }
  sim.init(pts, restN, n / ROPE.mass, ROPE.radius);
  pins = [];
  if (S.A) pins.push({ i: 0, obj: anchors.A });
  if (S.B) pins.push({ i: n - 1, obj: anchors.B });
  grab.i = -1;
  applyWeight();
  dots.geometry.setAttribute('position', new THREE.BufferAttribute(sim.pos, 3));
  updateLenUI();
  wake();
}
// the free end carries a steel ball of ROPE.weight kg (0 = none). Its particle gets the ball's mass and radius.
function applyWeight() {
  const n = sim.n, last = n - 1, pinnedEnd = pins.some((p) => p.i === last);
  const on = ROPE.weight > 0 && !pinnedEnd;
  sim.wBase.fill(n / ROPE.mass);
  sim.rad.fill(ROPE.radius);
  sim.radius = ROPE.radius;
  if (on) { sim.wBase[last] = 1 / ROPE.weight; sim.rad[last] = ballRadius(ROPE.weight); }
  ball.visible = on;
  if (on) ball.scale.setScalar(ballRadius(ROPE.weight));
  wake();
}
function setLength(l) {
  LEN = THREE.MathUtils.clamp(l, 0.5, 10);
  sim.rest = LEN / (sim.n - 1); // live: the rope reels in / out
  updateLenUI();
  wake();
}
function updateLenUI() {
  const sl = document.getElementById('lenSlider');
  sl.value = LEN; document.getElementById('lenVal').textContent = LEN.toFixed(2);
}

// ------------------------------------------------------------------ gizmo: anchors and the obstacle (W / E / R)
const gizmo = new TransformControls(camera, renderer.domElement);
const gizmoHelper = gizmo.getHelper ? gizmo.getHelper() : gizmo;
gizmo.setSpace('local');
gizmo.setSize(0.8);
scene.add(gizmoHelper);
let gizmoTarget = null, MODE = 'translate';
function select(t) {
  if (t === 'obstacle' && OBS.shape === 'none') t = anchors.A.visible ? 'A' : null;
  if ((t === 'A' || t === 'B') && !anchors[t].visible) t = OBS.shape !== 'none' ? 'obstacle' : null;
  gizmoTarget = t;
  if (!t) gizmo.detach(); else gizmo.attach(t === 'obstacle' ? obs : anchors[t]);
  applyGizmoMode();
  invalidate(false);
}
// anchors only move; rotate / scale act on the obstacle
function applyGizmoMode() {
  const anchor = gizmoTarget === 'A' || gizmoTarget === 'B';
  gizmo.setMode(anchor ? 'translate' : MODE);
  document.querySelectorAll('#modes .mode').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === MODE);
    b.classList.toggle('dim', anchor && b.dataset.mode !== 'translate');
  });
}
function setGizmoMode(mode) { MODE = mode; applyGizmoMode(); invalidate(false); }
let drag0 = { s: 1, k: [1, 1, 1] };
gizmo.addEventListener('dragging-changed', (e) => {
  orbit.enabled = !e.value;
  if (e.value) drag0 = { s: OBS.size, k: [OBS.kx, OBS.ky, OBS.kz] };
});
gizmo.addEventListener('objectChange', () => {
  if (gizmoTarget === 'obstacle') {
    if (gizmo.mode === 'scale') { // centre handle: overall size; one axis: stretch that axis (as in Boolean)
      const s = obs.scale, f = [s.x / (drag0.s * drag0.k[0]), s.y / (drag0.s * drag0.k[1]), s.z / (drag0.s * drag0.k[2])];
      const uniform = Math.abs(f[0] - f[1]) < 1e-4 && Math.abs(f[1] - f[2]) < 1e-4;
      // the sphere stays round: any handle scales it, by the axis that moved most
      const fs = f.reduce((a, b) => (Math.abs(b - 1) > Math.abs(a - 1) ? b : a), 1);
      if (OBS.shape === 'sphere') OBS.size = THREE.MathUtils.clamp(drag0.s * fs, 0.1, 6);
      else if (uniform) OBS.size = THREE.MathUtils.clamp(drag0.s * f[0], 0.1, 6);
      else [OBS.kx, OBS.ky, OBS.kz] = drag0.k.map((k, i) => THREE.MathUtils.clamp(k * f[i], 0.05, 10));
    }
    const r = obs.rotation;
    Object.assign(OBS, { x: obs.position.x, y: obs.position.y, z: obs.position.z,
      rx: THREE.MathUtils.radToDeg(r.x), ry: THREE.MathUtils.radToDeg(r.y), rz: THREE.MathUtils.radToDeg(r.z) });
    applyObstacle();
  } else if (gizmoTarget) {
    const a = anchors[gizmoTarget];
    a.position.y = Math.max(0.07, a.position.y);
  }
  wake();
});
document.querySelectorAll('#modes .mode').forEach((b) => { b.onclick = () => setGizmoMode(b.dataset.mode); });
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) return;
  const k = e.key.toLowerCase();
  const mode = { w: 'translate', e: 'rotate', r: 'scale' }[k];
  if (mode) { setGizmoMode(mode); e.preventDefault(); }
  if (e.code === 'Space') { togglePause(); e.preventDefault(); }
});
document.getElementById('lenSlider').addEventListener('input', (e) => setLength(+e.target.value));

// ------------------------------------------------------------------ grabbing the rope with the pointer
// Pointer down on the rope (or the ball) grabs the nearest particle: it follows the pointer on a plane facing the
// camera until release, and the rope is thrown with the drag velocity. Clicking an anchor or the obstacle puts the
// gizmo on it. Runs in the capture phase so a grab never also orbits the camera.
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function setNdc(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  camera.updateMatrixWorld();
  ray.setFromCamera(ndc, camera);
}
function pickParticle() {
  const o = ray.ray.origin, d = ray.ray.direction, p = sim.pos;
  let best = -1, bestScore = 1, bestT = Infinity;
  for (let i = 0; i < sim.n; i++) {
    const x = p[3 * i] - o.x, y = p[3 * i + 1] - o.y, z = p[3 * i + 2] - o.z;
    const t = x * d.x + y * d.y + z * d.z;
    if (t <= 0) continue;
    const dist = Math.hypot(x - d.x * t, y - d.y * t, z - d.z * t);
    const tol = Math.max(sim.rad[i] * 1.6, t * 0.018); // a few pixels of slack, more for a thin far rope
    const score = dist / tol;
    if (score < bestScore) { best = i; bestScore = score; bestT = t; }
  }
  return { i: best, t: bestT };
}
addEventListener('pointerdown', (e) => {
  if (e.target !== renderer.domElement || e.button !== 0) return;
  setNdc(e);
  if (gizmo.object && gizmo.enabled) { gizmo.pointerHover({ x: ndc.x, y: ndc.y, button: 0 }); if (gizmo.axis) return; }
  const part = pickParticle();
  const objs = [anchors.A, anchors.B, obsMeshes[OBS.shape], ball].filter((m) => m && m.visible && (m !== obsMeshes[OBS.shape] || obs.visible));
  const hit = ray.intersectObjects(objs, false)[0];
  if (hit && (part.i < 0 || hit.distance < part.t)) {
    if (hit.object === ball) { startGrab(sim.n - 1, e); return; }
    select(hit.object === anchors.A ? 'A' : hit.object === anchors.B ? 'B' : 'obstacle');
    return;
  }
  if (part.i >= 0) startGrab(part.i, e);
}, true);
function startGrab(i, e) {
  e.stopPropagation(); e.preventDefault();
  if (pins.some((p) => p.i === i)) { select(i === 0 ? 'A' : 'B'); return; }
  grab.i = i;
  const p = new THREE.Vector3().fromArray(sim.pos, 3 * i);
  grab.target.copy(p);
  grab.plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()).negate(), p);
  orbit.enabled = false;
  renderer.domElement.style.cursor = 'grabbing';
  wake();
}
addEventListener('pointermove', (e) => {
  if (grab.i < 0) return;
  setNdc(e);
  if (ray.ray.intersectPlane(grab.plane, _v)) { grab.target.copy(_v); grab.target.y = Math.max(grab.target.y, sim.rad[grab.i]); }
  wake();
});
addEventListener('pointerup', () => {
  if (grab.i < 0) return;
  grab.i = -1; orbit.enabled = true; renderer.domElement.style.cursor = ''; wake();
});

// ------------------------------------------------------------------ panel (Cloth_Sim / Boolean style)
const panel = createPanel({
  title: 'Rope settings',
  methods: [
    {
      id: 'xpbd', label: 'XPBD', desc: 'Extended position-based dynamics: many small substeps, one constraint pass each. Stiffness is a compliance, independent of the step count.',
      params: [
        { key: 'substeps', label: 'substeps', min: 1, max: 60, step: 1, value: METHODS.xpbd.substeps },
        { key: 'compliance', label: 'stretch compliance', min: 1e-10, max: 1e-2, log: true, value: METHODS.xpbd.compliance, title: 'm/N: 0 = inextensible, higher = elastic' },
        { key: 'bendCompliance', label: 'bend compliance', min: 1e-5, max: 100, log: true, value: METHODS.xpbd.bendCompliance, title: 'Higher = floppier' },
        { key: 'tethers', label: 'long-range tethers', options: ['on', 'off'], value: METHODS.xpbd.tethers,
          title: 'Keep every particle within its rest length (along the rope) of the pins: stops a heavy end weight stretching the rope' },
      ],
      apply(v) { Object.assign(METHODS.xpbd, v); wake(); },
    },
    {
      id: 'pbd', label: 'PBD (Verlet)', desc: 'Jakobsen-style Verlet: one step per frame, constraints relaxed N times. Heavy loads stretch it; stiffness depends on the iterations.',
      params: [
        { key: 'iters', label: 'iterations', min: 1, max: 100, step: 1, value: METHODS.pbd.iters },
        { key: 'stiffness', label: 'stretch stiffness', min: 0, max: 1, step: 0.01, value: METHODS.pbd.stiffness },
        { key: 'bendStiffness', label: 'bend stiffness', min: 0, max: 1, step: 0.01, value: METHODS.pbd.bendStiffness },
      ],
      apply(v) { Object.assign(METHODS.pbd, v); wake(); },
    },
    {
      id: 'spring', label: 'Mass-spring', desc: 'Springs + semi-implicit Euler. Needs tiny steps: a spring too stiff for the step size explodes (the rope then resets).',
      params: [
        { key: 'substeps', label: 'substeps', min: 5, max: 300, step: 1, value: METHODS.spring.substeps },
        { key: 'k', label: 'spring k N/m', min: 100, max: 1e6, log: true, value: METHODS.spring.k },
        { key: 'kd', label: 'spring damping', min: 0, max: 20, step: 0.1, value: METHODS.spring.kd },
        { key: 'kb', label: 'bend k N/m', min: 0, max: 500, step: 1, value: METHODS.spring.kb },
      ],
      apply(v) { Object.assign(METHODS.spring, v); wake(); },
    },
  ],
  sections: [
    {
      label: 'Rope', desc: 'Segments restarts the scene; the rest changes live. End weight hangs a steel ball on a free end.',
      params: [
        { key: 'segments', label: 'segments', min: 10, max: 200, step: 1, value: ROPE.segments },
        { key: 'radius', label: 'radius m', min: 0.008, max: 0.08, step: 0.001, value: ROPE.radius },
        { key: 'mass', label: 'rope mass kg', min: 0.05, max: 5, step: 0.01, value: ROPE.mass },
        { key: 'weight', label: 'end weight kg', min: 0, max: 40, step: 0.1, value: ROPE.weight },
      ],
      apply(key, v) {
        ROPE[key] = v;
        if (key === 'segments') buildRope(); else applyWeight();
      },
    },
    {
      label: 'Simulation', desc: 'Shared by all three methods',
      params: [
        { key: 'gravity', label: 'gravity m/s²', min: 0, max: 20, step: 0.01, value: PHYS.gravity },
        { key: 'damping', label: 'air damping', min: 0, max: 3, step: 0.01, value: PHYS.damping },
        { key: 'friction', label: 'friction', min: 0, max: 1.5, step: 0.01, value: PHYS.friction },
        { key: 'self', label: 'self collision', options: ['on', 'off'], value: PHYS.self },
        { key: 'timeScale', label: 'time scale', min: 0.05, max: 1, step: 0.01, value: PHYS.timeScale, title: 'Slow motion' },
      ],
      apply(key, v) { PHYS[key] = v; wake(); },
    },
    {
      label: 'Light', desc: 'Sun position (three.js axes, Y up, relative to the scene centre) and the environment reflections',
      params: [
        { key: 'x', label: 'sun X m', min: -10, max: 10, step: 0.1, value: L.x },
        { key: 'y', label: 'sun Y m (height)', min: 0.2, max: 10, step: 0.1, value: L.y },
        { key: 'z', label: 'sun Z m', min: -10, max: 10, step: 0.1, value: L.z },
        { key: 'intensity', label: 'sun intensity', min: 0, max: 8, step: 0.05, value: L.intensity },
        { key: 'envRotation', label: 'env rotation °', min: 0, max: 360, step: 1, value: L.envRotation },
        { key: 'envIntensity', label: 'env intensity', min: 0, max: 2, step: 0.01, value: L.envIntensity },
      ],
      apply(key, v) { L[key] = v; applyLight(); },
    },
    {
      label: 'Look', desc: 'The rope material',
      params: [
        { key: 'color', label: 'rope colour', color: true, value: ROPE.color },
        { key: 'twist', label: 'strand twist', min: 0.25, max: 4, step: 0.01, value: ROPE.twist, title: 'Strand turns per rope circumference' },
        { key: 'rough', label: 'roughness', min: 0, max: 1, step: 0.01, value: ROPE.rough },
        { key: 'points', label: 'show particles', options: ['off', 'on'], value: ROPE.points },
      ],
      apply(key, v) {
        ROPE[key] = v;
        ropeMat.color.set(ROPE.color); ropeMat.roughness = ROPE.rough;
        dots.visible = ROPE.points === 'on';
        invalidate();
      },
    },
  ],
  initial: method,
  onSelect(m) { method = m.id; wake(); },
});
dots.visible = ROPE.points === 'on';

// top-right buttons
const btn = (id) => document.getElementById(id);
btn('reset').onclick = () => { location.href = location.pathname; };
function togglePause() {
  SIM.paused = !SIM.paused;
  btn('pause').textContent = SIM.paused ? 'play' : 'pause';
  btn('pause').classList.toggle('on', SIM.paused);
  wake();
}
btn('pause').onclick = togglePause;
document.querySelectorAll('#scenes button').forEach((b) => { b.onclick = () => loadScene(b.dataset.scene); });
document.querySelectorAll('#obstacles button').forEach((b) => {
  b.onclick = () => {
    OBS.shape = b.dataset.obs;
    applyObstacle();
    select(OBS.shape === 'none' ? 'A' : 'obstacle');
  };
});
loadScene(sceneName);

// ------------------------------------------------------------------ resize
function placePanel() {
  const box = document.getElementById('shapes').getBoundingClientRect();
  document.documentElement.style.setProperty('--panel-top', `${Math.round(box.bottom + 8)}px`);
}
document.querySelector('.ms-toggle')?.addEventListener('click', placePanel);
// ?thumb: portfolio-thumbnail layout (no UI / gizmo, big title on the left, rope on the right) — as in Boolean
const THUMB = params.has('thumb');
if (THUMB) {
  document.body.classList.add('thumb');
  const font = document.createElement('link');
  font.rel = 'stylesheet';
  font.href = 'https://fonts.googleapis.com/css2?family=Montserrat:wght@800&display=block';
  document.head.appendChild(font);
  const css = document.createElement('style');
  css.textContent = `body.thumb #hud, body.thumb #ui, body.thumb #shapes, body.thumb .ms-panel, body.thumb .ms-toggle,
    body.thumb #loading { display: none !important; }
    body.thumb::after { content: ''; position: fixed; inset: 0; z-index: 4; pointer-events: none;
      background: linear-gradient(90deg, rgba(16, 18, 28, 0.72) 0%, rgba(16, 18, 28, 0.45) 38%, rgba(16, 18, 28, 0) 62%); }
    #thumbTitle { position: fixed; left: 2.9vw; top: 27.6vh; z-index: 5; pointer-events: none; color: #fff;
      font: 800 13.9vh/15.3vh 'Montserrat', sans-serif; letter-spacing: -0.01em;
      text-shadow: 0 0.4vh 1.6vh rgba(0, 0, 0, 0.55), 0 0 4vh rgba(0, 0, 0, 0.35); }`;
  document.head.appendChild(css);
  const title = document.createElement('div');
  title.id = 'thumbTitle';
  title.innerHTML = 'Real-Time<br>Rope<br>Physics';
  document.body.appendChild(title);
}
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.fov = w < h ? 55 : 35;
  const docked = w >= 900;
  panel.layout(docked);
  if (THUMB) camera.setViewOffset(w, h, -w * 0.218, 0, w, h);
  else if (docked) camera.setViewOffset(w, h, -(panel.el.offsetWidth + 10) / 2, 0, w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  placePanel();
}
addEventListener('resize', resize);
resize();

// ------------------------------------------------------------------ adaptive resolution (as in Boolean)
const markInput = () => { RES.lastInput = performance.now(); };
orbit.addEventListener('change', markInput);
gizmo.addEventListener('objectChange', markInput);
renderer.domElement.addEventListener('pointerdown', () => { RES.pointerDown = true; markInput(); });
addEventListener('pointerup', () => { RES.pointerDown = false; markInput(); });
renderer.domElement.addEventListener('wheel', markInput, { passive: true });
function setRes(s) {
  s = Math.round(THREE.MathUtils.clamp(s, RES.min, 1) * 20) / 20;
  if (s !== RES.applied) { renderer.setPixelRatio(BASE_PR * s); RES.applied = s; invalidate(false); }
}
function adaptRes(now, dt) {
  RES.ema += (dt - RES.ema) * 0.15;
  const active = RES.pointerDown || now - RES.lastInput < 400;
  if (!active) { setRes(1); return; }
  if (now >= RES.nextAdjust) {
    if (RES.ema > 1 / 45 && RES.scale > RES.min) { RES.scale -= 0.05; RES.nextAdjust = now + 150; }
    else if (RES.ema < 1 / 57 && RES.scale < 1) { RES.scale += 0.05; RES.nextAdjust = now + 400; }
  }
  setRes(RES.scale);
}
orbit.addEventListener('change', () => invalidate(false));
gizmo.addEventListener('change', () => invalidate(false));
for (const ev of ['input', 'change', 'click', 'keydown']) addEventListener(ev, () => invalidate(), true);
addEventListener('resize', () => invalidate(false));

// ------------------------------------------------------------------ simulation step + loop
function stepSim(dt) {
  const kin = pins.map((p) => ({ i: p.i, x: p.obj.position.x, y: p.obj.position.y, z: p.obj.position.z }));
  if (grab.i >= 0) kin.push({ i: grab.i, x: grab.target.x, y: grab.target.y, z: grab.target.z });
  sim.setKinematic(kin);
  const P = { method, ...METHODS[method], gravity: PHYS.gravity, damping: PHYS.damping, friction: PHYS.friction, self: PHYS.self === 'on', tethers: method === 'xpbd' && METHODS.xpbd.tethers === 'on' };
  const t0 = performance.now();
  sim.step(dt, P, OBS.shape === 'none' ? null : obstacleSdf);
  SIM.ms += (performance.now() - t0 - SIM.ms) * 0.1;
  const { max: v, rms } = sim.speeds();
  if (!Number.isFinite(v) || v > 300) { // blew up (mass-spring too stiff for its step): start over
    SIM.exploded = performance.now();
    buildRope();
    return;
  }
  SIM.stretch = sim.stretch();
  // asleep once the rope has (nearly) stopped for 1.5 s and nothing is held: RMS speed under 1 cm/s and no particle
  // faster than 5 cm/s (a light free tip keeps whipping slowly for a long time at low damping)
  if (rms < 0.01 && v < 0.05 && grab.i < 0) { if (++SIM.quiet > 90) SIM.awake = false; } else SIM.quiet = 0;
}
function updateRopeVisual() {
  const n = sim.n, p = sim.pos;
  ropeMesh.update(p, n, sim.rest, ROPE.radius, ROPE.twist);
  caps[0].position.fromArray(p, 0); caps[1].position.fromArray(p, 3 * (n - 1));
  for (const c of caps) c.scale.setScalar(ROPE.radius * 0.98);
  if (ball.visible) ball.position.fromArray(p, 3 * (n - 1));
  dots.geometry.attributes.position.needsUpdate = true;
}

let last = performance.now(), fpsT = 0, frames = 0, fps = 0;
function frame(now) {
  const dt = Math.min(1 / 30, (now - last) / 1000); last = now;
  orbit.update();
  adaptRes(now, dt);
  if (SIM.awake && !SIM.paused && dt > 1e-4) { // (the first rAF timestamp can be earlier than start-up: no negative steps)
    stepSim(dt * PHYS.timeScale);
    RD.dirty = true; RD.shadows = true;
  }
  if (RD.dirty) {
    RD.dirty = false;
    if (RD.shadows) { renderer.shadowMap.needsUpdate = true; RD.shadows = false; }
    updateRopeVisual();
    renderer.render(scene, camera);
    frames++;
  }
  fpsT += Math.max(dt, 0);
  if (fpsT > 0.5) {
    fps = frames / fpsT; frames = 0; fpsT = 0;
    const st = SIM.stretch * 100;
    const boom = now - SIM.exploded < 2500 ? '<span class="warn">exploded: spring too stiff for the step, reset</span>\n' : '';
    const sub = method === 'pbd' ? `${Math.round(METHODS.pbd.iters)} iterations` : `${sim.lastSubsteps} substeps`;
    hud.innerHTML = `${boom}${fps > 0 ? fps.toFixed(0) + ' fps' : 'idle'}${SIM.paused ? ' (paused)' : ''}  ·  res ${(BASE_PR * RES.applied).toFixed(2)}x\n`
      + `${METHOD_LABEL[method]} · ${sim.n} particles · ${sub} · sim ${SIM.ms.toFixed(2)} ms\n`
      + `${sceneName} · length ${LEN.toFixed(2)} m · stretch ${st >= 0 ? '+' : ''}${st.toFixed(2)} %`;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// test hooks
window.dbg = { scene, camera, orbit, renderer, gizmo, sim, grab, pins, ROPE, PHYS, METHODS, OBS, SIM, RD, invalidate, wake, loadScene, buildRope, applyObstacle, setLength, stepSim, updateRopeVisual,
  get method() { return method; }, select: (m) => panel.select(m) };
if (params.has('nogizmo') || THUMB) { gizmo.enabled = false; gizmoHelper.visible = false; }
