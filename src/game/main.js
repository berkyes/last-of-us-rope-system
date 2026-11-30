// Cable puzzle: a third-person character carries a generator cable across a blockout yard and plugs it into a power
// panel. Scene setup and look are the sibling projects' (navy fog, RoomEnvironment, hemisphere + sun, dev grids).
// The rope solver is the lab's XPBD (src/rope.js); the character is IK_Bones' Mixamo Y Bot, posed procedurally.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Rig } from '../ik.js';
import { buildLevel, FENCE_H } from './level.js';
import { Cable, CABLE, GATHER } from './cable.js';
import { closestSegSeg } from '../rope.js';
import { Player, THROW as SWING } from './player.js';
import { Input } from './input.js';
import { Anim } from './anim.js';

const params = new URLSearchParams(location.search);
// a phone: a small touch screen, or a phone's browser, or ?phone (as on a phone, for tests on a desktop). Phones get
// the cheaper settings (LOW, and the options panel's phone defaults).
const isPhone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820 || /Android|iPhone|iPad/i.test(navigator.userAgent) || /[?&]phone(&|=|$)/.test(location.search);
const LOW = params.get('quality') ? params.get('quality') === 'low' : isPhone;
const AWALK = params.has('awalk') ? +params.get('awalk') : 1e9;
const DEMO = params.has('demo');                 // autopilot plays the level (also used by the headless tests)
const FREEZE = params.has('t') ? +params.get('t') : Infinity; // stop the clock at this time (screenshots)
const THROW = { speed: 13.125, lift: 0.3 };      // m/s (1.25 x the original 10.5), and radians the throw is aimed above the camera's line
// dev knobs for A/B tests: ?fobs=<obstacle friction>&sweeps=<1|2>
if (params.has('fobs')) CABLE.frictionObs = +params.get('fobs');
if (params.has('sweeps')) CABLE.sweeps = +params.get('sweeps');
if (params.has('bend')) CABLE.bendCompliance = +params.get('bend');
if (params.has('self')) CABLE.selfCollide = params.get('self') !== '0';
for (const k of ['throwPlug', 'throwHand', 'throwBodyFree', 'tugW', 'tugZ', 'tugX', 'internalDamp', 'groundDrag', 'farInertia', 'farDrag', 'looseInertia', 'reelSideDamp', 'reelTaper', 'reel', 'payMargin', 'slackMin', 'softStop', 'giveFrom', 'giveMax', 'payGain', 'flow', 'substeps']) if (params.has(k)) CABLE[k] = +params.get(k);
if (params.has('coilbend')) CABLE.coilBend = +params.get('coilbend');
const CAM = { dist: 3.0, side: 0.55, height: 1.5, fov: 50, aimDist: 2.0, aimSide: 0.78, aimFov: 42 };

// ------------------------------------------------------------------ renderer / scene
// (MSAA is fixed when the WebGL context is made: the options panel's switch reloads the page with ?aa=0 / without it)
// MSAA: on a desktop unless ?aa=0, on a phone only with ?aa=1 (off by default there: it costs a phone's GPU much).
const MSAA = params.has('aa') ? params.get('aa') !== '0' : !isPhone;
const renderer = new THREE.WebGLRenderer({ antialias: MSAA, powerPreference: 'high-performance' });
const baseRatio = +Math.min(devicePixelRatio, isPhone ? 1.25 : 2).toFixed(2); // (the options panel can drop it to 1)
renderer.setPixelRatio(baseRatio);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.LinearToneMapping;
renderer.shadowMap.enabled = !isPhone; // (no shadows at all on a phone: the options panel's 'Shadows' can turn them on to compare)
renderer.shadowMap.type = LOW ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);
const canvas = renderer.domElement;

const BG = 0x1b1e2b;
const scene = new THREE.Scene();
scene.background = new THREE.Color(BG);
scene.fog = new THREE.Fog(BG, 22, 46);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
// The power: plugging the cable in switches on the yard's lamps (level.updateLights: one by one, with a flicker).
// LIT could also raise the sky light, sun and reflections with it; it does not (the yard keeps its own light).
const LIT = { env: [0.44, 0.44], hemi: [0.8, 0.8], sun: [2.4, 2.4], exposure: [1, 1] }; // (off, on: the same now, the lamps alone light the yard up)
scene.environmentIntensity = LIT.env[0];
scene.environmentRotation.set(0, THREE.MathUtils.degToRad(253), 0);
const hemi = new THREE.HemisphereLight(0xdfe6ff, 0x2a2d3a, LIT.hemi[0]);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, LIT.sun[0]);
sun.castShadow = !isPhone;
sun.shadow.mapSize.set(LOW ? 1024 : 2048, LOW ? 1024 : 2048);
Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 0.1, far: 50 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
const SUN_OFF = new THREE.Vector3(5.5, 13, 8.5);
scene.add(sun, sun.target);
const camera = new THREE.PerspectiveCamera(CAM.fov, 1, 0.08, 80);

// ------------------------------------------------------------------ world
const [gltf, animData, genGltf, panelGltf] = await Promise.all([
  new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('assets/character.glb'),
  fetch('assets/anims.json').then((r) => r.json()), // the Mixamo locomotion clips (tools/make-anims.mjs)
  // the generator and the power panel: models made in Blender (assets/props.blend), one mesh each, a primitive per
  // material (meshopt-compressed GLB)
  new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('assets/generator.glb'),
  new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('assets/panel.glb'),
]);
document.getElementById('loading').remove();
const level = buildLevel(scene, renderer, { generator: genGltf.scene, panel: panelGltf.scene });
const baseExposure = renderer.toneMappingExposure;
const charRoot = new THREE.Group();
charRoot.add(gltf.scene);
scene.add(charRoot);
let skinned = null;
gltf.scene.traverse((o) => { if (o.isSkinnedMesh) { o.castShadow = o.receiveShadow = true; o.frustumCulled = false; skinned ??= o; } });
// The character comes with MeshPhysicalMaterial, the costliest shader there is, and covers a large part of the screen.
// None of its extras are used (clearcoat, sheen, transmission 0; ior 1.5, which is what Standard assumes), so
// MeshStandardMaterial with the same colour, roughness and metalness looks the same and costs less per pixel.
const charMats = new Map(); // (Physical -> Standard; the ?perf test can put the original back)
gltf.scene.traverse((o) => {
  if (!o.isMesh || !o.material?.isMeshPhysicalMaterial) return;
  const p = o.material, s = new THREE.MeshStandardMaterial({ name: p.name, color: p.color, roughness: p.roughness, metalness: p.metalness,
    map: p.map, normalMap: p.normalMap, roughnessMap: p.roughnessMap, metalnessMap: p.metalnessMap, emissive: p.emissive, emissiveIntensity: p.emissiveIntensity, side: p.side });
  charMats.set(o, [p, s]);
  o.material = s;
});
const rig = new Rig(charRoot, skinned.skeleton.bones); // records the T-pose while the root is still at the origin
const player = new Player(rig, level, new Anim(animData, rig));
const cable = new Cable(scene, level, renderer, LOW);
const input = new Input(canvas);

// throw arc + where it lands. The arc is ONE line: a ribbon that faces the camera, with soft edges (its texture fades
// to nothing across it) and wider the further off it is. It is depth-tested, so the fence's wires and the boxes
// are in front of it where they are in front. (Before: a dashed 1-pixel line drawn over everything.)
const ARC_N = 96;
const arcPts = new Float32Array(3 * ARC_N);
const arcGeo = new THREE.BufferGeometry();
{
  const uv = new Float32Array(4 * ARC_N), col = new Float32Array(8 * ARC_N).fill(1), idx = [];
  for (let i = 0; i < ARC_N; i++) {
    uv[4 * i] = 0; uv[4 * i + 2] = 1; uv[4 * i + 1] = uv[4 * i + 3] = i / (ARC_N - 1);
    if (i < ARC_N - 1) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  }
  arcGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6 * ARC_N), 3));
  arcGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  arcGeo.setAttribute('color', new THREE.BufferAttribute(col, 4));
  arcGeo.setIndex(idx);
}
const arcTex = (() => {
  const c = document.createElement('canvas'); c.width = 64; c.height = 4;
  const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 64, 0);
  for (const [t, a] of [[0, 0], [0.18, 0.12], [0.36, 0.8], [0.5, 1], [0.64, 0.8], [0.82, 0.12], [1, 0]]) gr.addColorStop(t, `rgba(255,255,255,${a})`);
  g.fillStyle = gr; g.fillRect(0, 0, 64, 4);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
const arc = new THREE.Mesh(arcGeo, new THREE.MeshBasicMaterial({ map: arcTex, vertexColors: true, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
arc.frustumCulled = false; arc.renderOrder = 5; arc.visible = false;
const land = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.22, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false }));
land.renderOrder = 5; land.visible = false;
scene.add(arc, land);

// ------------------------------------------------------------------ camera (third person, over the right shoulder)
const cam = { yaw: level.spawn.yaw, pitch: 0.16, pivot: new THREE.Vector3(), dist: CAM.dist, side: CAM.side, aim: 0 };
const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _n = [0, 0, 0];
const UP = new THREE.Vector3(0, 1, 0);
function camAxes() {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  _f.set(Math.sin(cam.yaw) * cp, -sp, Math.cos(cam.yaw) * cp); // forward
  _r.set(-Math.cos(cam.yaw), 0, Math.sin(cam.yaw));             // right
}
function placeCamera(dt, snap) {
  cam.aim += ((aiming ? 1 : 0) - cam.aim) * (snap ? 1 : 1 - Math.exp(-10 * dt));
  _v.set(player.pos.x, CAM.height, player.pos.z);
  if (snap) cam.pivot.copy(_v); else cam.pivot.lerp(_v, 1 - Math.exp(-16 * dt));
  camAxes();
  // (a tall, narrow screen (a phone held upright) sees little to the sides: aiming there hardly moves in, keeps the
  // character nearer the middle and does not narrow the view, or the character goes off the edge of the screen)
  const tall = THREE.MathUtils.clamp((innerHeight / innerWidth - 1) / 0.6, 0, 1), L = THREE.MathUtils.lerp;
  const aimSide = L(CAM.aimSide, 0.22, tall), aimDist = L(CAM.aimDist, 3.4, tall), aimFov = L(CAM.aimFov, CAM.fov, tall);
  const side = L(CAM.side, aimSide, cam.aim), dist = L(CAM.dist, aimDist, cam.aim);
  // out to the shoulder, then back: both legs are shortened by whatever is in the way
  const s = Math.max(0, level.rayDist(cam.pivot, _r, side + 0.25) - 0.25);
  _v.copy(cam.pivot).addScaledVector(_r, s);
  _v2.copy(_f).negate();
  const want = Math.max(0.35, level.rayDist(_v, _v2, dist + 0.3) - 0.3);
  cam.dist = want < cam.dist || snap ? want : cam.dist + (want - cam.dist) * (1 - Math.exp(-6 * dt));
  camera.position.copy(_v).addScaledVector(_f, -cam.dist);
  if (camera.position.y < 0.15) camera.position.y = 0.15;
  camera.lookAt(_v2.copy(camera.position).add(_f));
  const fov = L(CAM.fov, aimFov, cam.aim) * (innerWidth < innerHeight ? 1.25 : 1);
  if (Math.abs(fov - camera.fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
}

// ------------------------------------------------------------------ UI
const $ = (id) => document.getElementById(id);
// (touch: a drawn hand, in the colour of what it is on. The hand emoji is yellow, and so are the key chips and the
// buttons' highlight: it vanished.)
const HAND_ICON = '<span class="hand" aria-label="hand"></span>'; // (the raised hand, a mask: see .hand in index.html)
const KEYS = {
  kbm: { interact: 'E', aim: 'RMB / Q', throw: 'LMB / Space', move: 'W A S D', look: 'Mouse', sprint: 'Shift', restart: 'R' },
  touch: { interact: HAND_ICON, aim: 'AIM', throw: 'THROW', move: 'joystick', look: 'drag', sprint: '', restart: '' },
};
let device = '';
function setDevice(d) {
  if (d === device) return;
  device = d;
  document.body.dataset.device = d;
  const K = KEYS[d];
  const it = (k, what) => `<span><b>${k}</b> ${what}</span>`;
  $('help').innerHTML = `<div>${it(K.move, 'Move')}${it(K.look, 'Look')}${K.sprint ? it(K.sprint, 'Run') : ''}${K.restart ? it(K.restart, 'Restart') : ''}</div>`
    + `<div>${it(K.interact, 'Pick up / plug in / drop')}${it(K.aim, 'Aim')}${it(K.throw, 'Throw')}</div>`;
}
const mission = { picked: false, thrown: false, done: false, shortT: 0, hintT: 0 };
function setObjective() {
  const row = (ok, cur, text) => `<div class="${ok ? 'ok' : cur ? 'cur' : ''}"><i>${ok ? '✓' : '○'}</i>${text}</div>`;
  $('steps').innerHTML = row(mission.picked, !mission.picked, 'Pick up the generator cable')
    + row(mission.thrown || mission.done, mission.picked && !mission.thrown && !mission.done, 'Get it across the fence')
    + row(mission.done, mission.thrown && !mission.done, 'Plug it into the power panel');
}
// (text is HTML: the keys in it go in <b>, see key())
const key = (k) => `<b>${k}</b>`;
function hint(text, secs = 6) { $('hint').innerHTML = text; $('hint').classList.add('on'); mission.hintT = secs; }
// The game starts at once (no start screen): what to do is said in the hint pop-up at the top, and stays there
// until the cable is picked up for the first time (the next hint, how to aim and throw, then takes its place).
const intro = () => hint('Plug the <b>cable</b> into the <b class="green">power panel</b>', Infinity);
let promptKey = '';
// The tutorial for the first step: a label and a bobbing arrow over the cable where it lies in front of the
// player at the start (on one particle of it, so it stays on the cable if that moves). It is there from the moment
// the game starts until the cable has been picked up once; it gives way to the E prompt when you are at the cable.
let tutI = -1, tutKey = '';
function updateTut() {
  const el = $('tut');
  if (!el) return;
  const show = !mission.picked && !cable.held && !pending && !promptKey && tutSee();
  el.classList.toggle('on', !!show);
}
function tutSee() {
  if (tutI < 0) { // (the part of the cable nearest the player at the start: the low point of its S on the screen)
    let best = 1e9; const q = cable.sim.pos;
    for (let i = 8; i < cable.n - 4; i++) { const d = Math.hypot(q[3 * i] - player.pos.x, q[3 * i + 2] - player.pos.z); if (d < best) { best = d; tutI = i; } }
  }
  const el = $('tut'), key = KEYS[device || 'kbm'].interact;
  if (key !== tutKey) { el.querySelector('.lbl').innerHTML = `<kbd>${key}</kbd>Pick up the <span class="y">cable</span>`; tutKey = key; }
  cable.p(tutI, _v); _v.y += 0.06;
  _v.project(camera);
  if (_v.z >= 1) return false; // (behind the camera)
  // (kept on the screen: at its edge it still shows which way the cable is)
  const x = THREE.MathUtils.clamp(((_v.x + 1) / 2) * innerWidth, 90, innerWidth - 90), y = THREE.MathUtils.clamp(((1 - _v.y) / 2) * innerHeight, 110, innerHeight - 20);
  el.style.left = `${x}px`; el.style.top = `${y}px`;
  return true;
}
function setPrompt(action, world) {
  const el = $('prompt');
  if (!action) { if (promptKey) { el.classList.remove('on'); promptKey = ''; } return; }
  const key = KEYS[device].interact + action;
  if (key !== promptKey) { el.innerHTML = `<kbd>${KEYS[device].interact}</kbd>${action.replace(/cable/, '<span class="y">cable</span>')}`; el.classList.add('on'); promptKey = key; } // (the cable in yellow, as everywhere)
  _v.copy(world).project(camera);
  const on = _v.z < 1;
  el.style.left = `${on ? ((_v.x + 1) / 2) * innerWidth : innerWidth / 2}px`;
  el.style.top = `${on ? ((1 - _v.y) / 2) * innerHeight : innerHeight * 0.7}px`;
}
function restart() {
  cable.reset(); level.setPower(false);
  player.place(level.spawn.x, level.spawn.z, level.spawn.yaw);
  player.throwT = -1; player.reachT = 0;
  cam.yaw = level.spawn.yaw; cam.pitch = 0.16;
  Object.assign(mission, { picked: false, thrown: false, done: false, shortT: 0, hintT: 0 }); tutI = -1;
  $('done').classList.remove('on'); $('hint').classList.remove('on');
  pending = null; throwDone = false; player.stoopTarget = 0; player.stoop = 0; plugQueued = false;
  setObjective(); placeCamera(0, true);
  if (!DEMO) intro();
}
$('restart').onclick = restart;
// A phone's settings (measured on a phone with a switch panel that is gone now): no shadows (see the renderer), no
// MSAA (see MSAA), 1x resolution, and, should shadows be on, none from the fence or the small objects, hard-edged.
// The fence on a phone is lit with Phong (level.js). Desktop keeps everything.
if (isPhone) {
  renderer.setPixelRatio(1);
  for (const m of [...level.parts.linkMeshes, level.parts.frameMesh]) m.castShadow = false;
  for (const g of [...level.parts.lampGroups, level.parts.panel]) g.traverse((o) => { if (o.isMesh) o.castShadow = false; });
  renderer.shadowMap.type = THREE.BasicShadowMap;
}
// (the switch panel kept its switches in this tab's storage across a reload: cleared, nothing is kept any more)
try { sessionStorage.removeItem('ropeOpts'); localStorage.removeItem('ropeOpts'); } catch {}
// (no start screen: the first click on the view locks the pointer, see Input)
if (!DEMO) intro();
// touch buttons
const tap = (id, fn) => $(id).addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); fn(); }, { passive: false });
tap('tAct', () => { input.press.interact = true; });
tap('tAim', () => { input.touch.aim = !input.touch.aim; $('tAim').classList.toggle('on', input.touch.aim); });
tap('tThrow', () => { input.press.throw = true; });
// the joystick: always at the bottom left on a touch device (Input.stickBase); the knob shows where it is pushed
function placeStick() { const b = input.stickBase(), s = $('stick'); s.style.left = `${b.x}px`; s.style.top = `${b.y}px`; }
placeStick();
input.onStick = (x0, y0, mx, my, off) => {
  const s = $('stick');
  s.classList.toggle('on', !off);
  s.firstElementChild.style.transform = off ? '' : `translate(${mx * 46}px, ${-my * 46}px)`;
};

// ------------------------------------------------------------------ autopilot (?demo): plays the whole puzzle
let demo = null;
if (DEMO) {
  // ?demo=gate: the wrong way (carry the plug round through the gate: the cable runs out before the panel)
  const steps = params.get('demo') === 'gate' ? [
    ['wait', 0.6], ['pick', 'end'], ['goto', 6.6, 1.8], ['goto', 6.6, -1.9], ['goto', 2.0, -1.7], ['goto', -1.45, -4.5], ['wait', 60],
  ] : params.get('demo') === 'east' ? [
    // carry the plug straight away from the generator: 13.4 m away the cable still has slack (no limit), a little
    // further it is a straight line and stops you
    ['wait', 0.6], ['pick', 'end'], ['goto', 9.2, 3.5], ['wait', 1.5], ['goto', 12.4, 3.5], ['wait', 60],
  ] : params.get('demo') === 'carry' ? [
    // wind a coil, stand, walk up and down with it, stop: how restless is the coil? (coilRms in the probe)
    ['wait', 0.6], ['pick', 60], ['reeled'], ['wait', 4], ['goto', 4, 6.5], ['goto', -3, 6.5], ['goto', 4, 6.5], ['wait', 60],
  ] : params.get('demo') === 'pile' ? [
    // wind the whole cable into a coil and drop it: a heap of cable lying on itself
    ['wait', 0.6], ['pick', 60], ['reeled'], ['wait', 1], ['interact'], ['wait', 4],
    // ... then take the plug out of the heap and walk off with it: the heap has to come apart, not knot
    ['pick', 'plug'], ['wait', 0.5], ['goto', 6.5, 7.5], ['wait', 60],
  ] : params.get('demo') === 'wiggle' ? [
    // hold the plug, stand still and shake the hand for 3 s: how far along the cable does the shaking travel?
    // (the probe's `shake`: the most each part of the cable moved, in mm, by its distance from the hand)
    ['wait', 0.6], ['pick', 'end'], ['wait', 3], ['wiggle', 3], ['wait', 60],
  ] : params.get('demo') === 'wiggle2' ? [
    // the same shake, but 10.5 m from the generator: little slack, the cable lies almost straight
    ['wait', 0.6], ['pick', 'end'], ['goto', 6.5, 3.5], ['wait', 3], ['wiggle', 3], ['wait', 60],
  ] : params.get('demo') === 'wiggle3' ? [
    // ... and 12.4 m out: about a metre of slack, the cable is nearly a straight line on the floor
    ['wait', 0.6], ['pick', 'end'], ['goto', 8.4, 3.5], ['wait', 3], ['wiggle', 3], ['wait', 60],
  ] : params.get('demo') === 'unwind' ? [
    // take the cable 2 m from the generator, let it reel in (5 m coil, the rest dropped), then walk away east:
    // the coil must stay whole until the cable behind has gone straight, and only then unwind
    ['wait', 0.6], ['pick', 20], ['reeled'], ['wait', 1.5], ['goto', 2, 5], ['goto', 9.5, 3.5], ['wait', 60],
  ] : params.get('demo') === 'picks' ? [
    // pick the cable up in several places, one after the other (drop in between): near the generator, in the
    // middle, near the plug. Nothing may jump: see bodyJump / handSeg in the probe.
    ['wait', 0.6], ['pick', 10], ['wait', 2.5], ['interact'], ['wait', 1.5], ['pick', 45], ['wait', 2.5], ['interact'], ['wait', 1.5],
    ['pick', 100], ['wait', 2.5], ['interact'], ['wait', 1.5], ['pick', 'plug'], ['wait', 2.5], ['wait', 60],
  ] : params.get('demo') === 'back' ? [
    // carry the plug to the end of the cable, then walk 5 m back and stand: after a moment the hands wind the slack in
    ['wait', 0.6], ['pick', 'end'], ['goto', 12.4, 3.5], ['wait', 1.5], ['goto', 5.5, 3.5], ['wait', 60],
  ] : params.get('demo') === 'cross' ? [
    // carry the plug almost to the end of the cable, then walk two small circles there: the cable, in the air and
    // nearly taut, comes across the body from every side. It has to go round the body, not through.
    ['wait', 0.6], ['pick', 'end'], ['goto', 9.8, 3.5], ['goto', 9.9, 4.4], ['goto', 9.0, 4.5], ['goto', 8.8, 3.0], ['goto', 9.8, 2.9], ['goto', 9.9, 4.4], ['goto', 9.0, 4.5], ['goto', 8.8, 3.0], ['wait', 60],
  ] : params.get('demo') === 'tug' ? [
    // walk the plug to the end of the cable and go on pushing east for 3.5 s, let go, push again twice: the body
    // has to be held back by the cable, sway and settle, and be pulled back when the push stops (the probe's tugLog)
    ['wait', 0.6], ['pick', 'end'], ['goto', 9.4, 3.5], ['push', 1, 0, 3.5], ['wait', 2.5], ['push', 1, 0, 1.2], ['wait', 2], ['push', 1, 0, 0.35], ['wait', 60],
  ] : params.get('demo') === 'aimwind' ? [
    // pick the cable up mid-way and aim at once, holding it: the hands must go on winding the loose end in while
    // aiming (the coil grows, the plug comes into the hand), and only then the arm goes to the throw's wind-up
    ['wait', 0.6], ['pick', 60], ['wait', 1.2], ['aim', Math.PI, -0.3, 60], ['wait', 60],
  ] : params.get('demo') === 'aim' ? [
    // hold the plug by the fence and aim over it: for looking at the throw's guide line
    ['wait', 0.6], ['pick', 'end'], ['goto', -2.4, 2.5], ['aim', Math.PI, -0.6, 60], ['wait', 60],
  ] : params.get('demo') === 'near' ? [
    // walk up to the cable and stand there without picking it up: for looking at the E prompt
    ['wait', 0.6], ['goto', 1.0, 6.5], ['wait', 60],
  ] : params.get('demo') === 'lights' ? [
    // the power comes on at once (?lightsAt=<s>, default 1 s): for looking at the lamps and the lit yard
    ['wait', 60],
  ] : params.get('demo') === 'plugq' ? [
    // the cable thrown over as in the mission, picked up a few metres from the plug, carried to the panel and Plug in
    // pressed at once, before the loose end is in: the hands have to finish winding, then plug it in
    ['wait', 0.6], ['pick', 32], ['reeled'], ['goto', -2.4, 2.5], ['aim', Math.PI, -0.6, 0.9], ['throw'], ['wait', 2.4],
    ['goto', 6.6, 1.8], ['goto', 6.6, -1.9], ['goto', 2.0, -1.7], ['pickfar', 30], ['goto', -1.45, -4.5], ['face', Math.PI], ['interact'], ['wait', 60],
  ] : params.get('demo') === 'mid' ? [
    // pick the cable up in its middle and just stand there: how wildly does it move?
    ['wait', 0.6], ['pick', 70], ['wait', 60],
  ] : params.get('demo') === 'saw2' ? [
    // the real thing: wind a coil, throw it over the fence, go round, take it up on the far side and run about with it
    ['wait', 0.6], ['pick', 32], ['reeled'], ['goto', -2.4, +(params.get('tz') || 2.5)], ['aim', Math.PI, +(params.get('tp') || -0.6), 0.9], ['throw'], ['wait', 2.4],
    ['goto', 6.6, 1.8], ['goto', 6.6, -1.9], ['goto', 2.0, -1.7], ['pick', 'north'], ['wait', 1.5], ['goto', -10, -3], ['goto', 4, -4], ['goto', -11, -8], ['push', -1, -1, 2], ['goto', 5, -9], ['goto', -9, -2], ['wait', 60],
  ] : params.get('demo') === 'saw' ? [
    // the cable is over the fence (as in `slide`); take the plug on the far side and run up and down along the
    // fence with it, fast: the taut cable must stay ON TOP of the fence, not cut down into it (the probe's fenceCut)
    ['wait', 1.0], ['pick', 'plug'], ['wait', 1.0], ['goto', -9, -4], ['goto', 3, -5], ['goto', -9, -3], ['goto', 2, -6], ['goto', -12, -9], ['push', -1, -1, 2], ['goto', 4, -9], ['push', 1, -1, 2], ['goto', -11, -2], ['push', -1, 0, 2], ['wait', 60],
  ] : params.get('demo') === 'slide' ? [
    // the cable starts draped over the fence with only its last metre on the far side and 4 m of slack on the
    // generator's side (see SLIDE_WAY). Pick up the plug and walk to the panel: the slack has to be dragged over
    // the top of the fence.
    ['wait', 1.0], ['pick', 'plug'], ['wait', 1.0], ['goto', -1.45, -4.5], ['face', Math.PI], ['interact'], ['wait', 60],
  ] : [
    ['wait', 0.6], ['pick', 32], ['reeled'], ['goto', -2.4, +(params.get('tz') || 2.5)], ['aim', Math.PI, +(params.get('tp') || -0.6), 0.9], ['throw'], ['wait', 2.4],
    ['goto', 6.6, 1.8], ['goto', 6.6, -1.9], ['goto', 2.0, -1.7], ['pick', 'north'], ['reeled'], ['goto', -1.45, -4.5], ['face', Math.PI], ['interact'], ['wait', 60],
  ];
  // (?awalk=<step>: from that step of the script on, the autopilot walks at the player's walking speed)
  demo = { i: 0, t: 0, dir: new THREE.Vector3(), target: new THREE.Vector3() };
  if (params.get('demo') === 'slide' || params.get('demo') === 'saw') {
    const sx = params.has('slideX') ? +params.get('slideX') : -2.5; const sy = params.has('slideY') ? +params.get('slideY') : 2.72; // (?slideY=0.5: it starts THROUGH the fence, low down) // (where it crosses the fence; -3.7 is right on a post)
    const SLIDE_WAY = [[-3.6, 0.03, 3.4], [-2.0, 0.03, 4.4], [-3.4, 0.03, 2.0], [sx, 0.03, 0.25], [sx, sy, 0.14], [sx, sy, -0.14], [sx, 0.03, -0.25], [sx, 0.03, -4 - 2 * (2.72 - sy)]]; // (a lower crossing leaves more cable for the far side)
    cable.reset(SLIDE_WAY);
    player.place(-1.4, -2.4, Math.PI / 2);
    cam.yaw = Math.PI;
  }
  const walkTo = (x, z, stop) => { demo.dir.set(x - player.pos.x, 0, z - player.pos.z); const d = demo.dir.length(); demo.dir.multiplyScalar(d > stop ? 1 / d : 0); return d <= stop; };
  input.script = (dt) => {
    // (the autopilot keeps its own pace, 3.6 m/s, whatever the game's walking and running speeds are: the test
    // scripts' timings depend on it)
    const st = steps[Math.min(demo.i, steps.length - 1)], out = { dir: demo.dir.set(0, 0, 0), speed: demo.i >= AWALK ? 1.6 : 3.6 };
    demo.t += dt;
    const next = () => { demo.i++; demo.t = 0; };
    let aimYaw = null;
    if (st[0] === 'wait') { if (demo.t >= st[1]) next(); }
    else if (st[0] === 'wiggle') { if (demo.t < dt * 1.5) { wig.on = true; wig.t = 0; wig.p0.set(cable.sim.pos); wig.max.fill(0); } if (demo.t >= st[1]) { wig.on = false; next(); } }
    else if (st[0] === 'reeled') { if ((cable.plugInHand && demo.t > 0.5) || demo.t > 30) next(); } // the loose end is all in the coil
    else if (st[0] === 'push') { demo.dir.set(st[1], 0, st[2]).normalize(); if (demo.t >= st[3]) next(); } // (walk that way for so long)
    else if (st[0] === 'goto') { if (walkTo(st[1], st[2], 0.2) || demo.t > 9) next(); }
    else if (st[0] === 'pickfar') { // (pick the cable up st[1] particles before the plug)
      cable.p(cable.n - 1 - st[1], demo.target);
      if (walkTo(demo.target.x, demo.target.z, 0.55) && demo.t > 0.3) { out.interact = true; next(); }
    }
    else if (st[0] === 'pick') {
      let idx = cable.n - 1;
      if (typeof st[1] === 'number') idx = st[1];
      if (st[1] === 'plug') idx = cable.n - 1;
      if (st[1] === 'north') { idx = -1; for (let i = cable.n - 1; i >= 8; i--) if (cable.sim.pos[3 * i + 2] < -0.7 && cable.sim.pos[3 * i + 1] < 0.5) { idx = i; break; } }
      if (idx < 0) { next(); } else {
        cable.p(idx, demo.target);
        if (walkTo(demo.target.x, demo.target.z, 0.55) && demo.t > 0.3) { out.interact = true; next(); }
      }
    }
    else if (st[0] === 'aim') { out.aim = true; aimYaw = st[1]; cam.pitch += (st[2] - cam.pitch) * Math.min(1, dt * 6); if (demo.t >= st[3]) next(); }
    else if (st[0] === 'throw') { out.aim = true; aimYaw = Math.PI; out.throw = demo.t < 0.05; if (demo.t > 0.8) next(); }
    else if (st[0] === 'face') { aimYaw = st[1]; if (demo.t > 0.5) next(); }
    else if (st[0] === 'interact') { out.interact = true; next(); }
    // chase camera: behind the character, or where the step aims
    const want = aimYaw ?? (player.speed > 0.5 ? player.yaw : cam.yaw);
    let d = (want - cam.yaw) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
    cam.yaw += d * Math.min(1, dt * (aimYaw != null ? 8 : 2.2));
    if (st[0] !== 'aim' && st[0] !== 'throw') cam.pitch += (0.2 - cam.pitch) * Math.min(1, dt * 3);
    return out;
  };
}

// ------------------------------------------------------------------ loop
let plugQueued = false; // (Plug in was pressed while the loose end was still coming in: plug it in once it is)
let aiming = false, pending = null, throwDone = false, simT = 0, frozen = false, peakV = 0, peakVt = 0, coilRms = 0, coilMax = 0;
const coilPrev = new Float32Array(cable.sim.pos.length), coilHandPrev = new THREE.Vector3();
const _sq = new THREE.Quaternion(), _sq2 = new THREE.Quaternion();
const TRACE = params.has('trace') ? params.get('trace').split(',').map(Number) : null, traceRows = [];
const payVel = new Float32Array(cable.sim.vel.length);
const payStat = { byK: {}, nK: {}, n: 0, sp: 0, sum: 0, cnt: 0, max: 0, segMax: 0, segMin: 9, coil: 0, hand: new THREE.Vector3() };
const reelStat = { fs: 0, fn: 0, fAccSum: 0, fSum: 0, fSq: 0, fCnt: 0, fAccMax: 0, betw: 0, max: 0, tMax: 0, side: 0, tSide: 0, plug: 0, acc: 0, rv: 0, n: 0 };
const jumpStat = { p: new THREE.Vector3(), has: false, max: 0, t: 0 }, segStat = { max: 0, t: 0, i: 0, g: 0 };
const tugLog = params.get('demo') === 'tug' ? [] : null; // (test: the end of the cable, frame by frame)
// (test: how near the left forearm and hand come to the trunk while winding: the least gap between their colliders
// and the pelvis / belly / chest ones, in metres (negative: inside). Also the pelvis' lowest point of a pick-up.)
const windClear = { min: 9, t: 0, who: '', frames: 0, pelvisMin: 9 };
function leftArmClear() {
  const st = [0, 0]; let best = 9, who = '';
  const cap = (n) => BODY.find((l) => l.name === n).cap;
  for (const a of ['foreL', 'handL']) for (const b of ['pelvis', 'belly', 'chest', 'thighL', 'thighR']) {
    const A = cap(a), Bc = cap(b);
    const d = Math.sqrt(closestSegSeg(A.ax, A.ay, A.az, A.bx - A.ax, A.by - A.ay, A.bz - A.az, Bc.ax, Bc.ay, Bc.az, Bc.bx - Bc.ax, Bc.by - Bc.ay, Bc.bz - Bc.az, st)) - A.r - Bc.r;
    if (d < best) { best = d; who = a + '/' + b; }
  }
  return [best, who];
}
// (test: is the cable INSIDE a fence? Every piece of it that goes from one side of the fence's plane (z = 0) to the
// other, within a fence's length, has to do so above the fence's top. fenceCut: the furthest below the top such a
// crossing was found, in metres, and for how many frames one was more than 3 cm below.)
const yawWind = { y0: null, max: 0, frames: 0 }; // (test: how far the body turns while it winds, standing, with no input)
const throwStat = { t: -1, plugZ: [], far: 0 }; // (test: after a throw, where the plug is every 0.25 s, and how much cable ended on the far side)
const fenceCut = { max: 0, t: 0, x: 0, frames: 0, now: 0 }, boxPen = { max: 0, t: 0, at: null, frames: 0, now: 0 };
function fenceCrossing() {
  const q = cable.sim.pos, top = FENCE_H + 0.035; let worst = 0, wx = 0;
  for (let i = 0, a = 0; i < cable.n - 1; i++, a += 3) {
    const z0 = q[a + 2], z1 = q[a + 5];
    if (z0 * z1 > 0 || z0 === z1) continue;
    const t = z0 / (z0 - z1), x = q[a] + (q[a + 3] - q[a]) * t, y = q[a + 1] + (q[a + 4] - q[a + 1]) * t;
    if (x > 5.6 && x < 7.6) continue; // (the gate)
    if (top - y > worst) { worst = top - y; wx = x; }
  }
  return [worst, wx];
}
const penStat = { max: 0, t: 0, who: -1, frames: 0, cnt: 0, sum: 0 };
const armStat = player.arms.map((arm) => ({ arm, p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), n: 0, ev: {}, maxA: 0, tA: 0, maxV: 0, maxR: 0, tR: 0, sumA: 0, cnt: 0 }));
const wig = { on: false, t: 0, p0: new Float32Array(cable.sim.pos.length), max: new Float32Array(cable.n) };
const clampHand = (h) => player.clampHand(h);
// The character's body for the cable: capsules on the posed bones. Primitive shapes, not the skinned mesh: that
// would cost far too much to collide with, and a cable does not need its detail.
//   [name, bone a, bone b, from, to, radius, minY]   the capsule's axis runs from `from` to `to` along a -> b
// Legs only push cable that is off the floor (minY): cable lying on the ground is stepped over. The right hand has
// none (it holds the cable) and its forearm stops short of the wrist.
// Each capsule also keeps where it was in the last step (pax..pbz): the solver moves it from there to here over
// its substeps (see RopeSim.prepCaps).
const BODY = [
  ['pelvis', 'LeftUpLeg', 'RightUpLeg', -0.15, 1.15, 0.115, 0], ['belly', 'Hips', 'Spine1', 0, 1, 0.125, 0], ['chest', 'Spine1', 'Neck', 0, 0.75, 0.13, 0],
  ['shoulders', 'LeftArm', 'RightArm', 0.15, 0.85, 0.095, 0], ['neck', 'Neck', 'Head', 0, 1, 0.055, 0], ['head', 'Head', 'HeadTop_End', 0.3, 0.6, 0.095, 0],
  ['armL', 'LeftArm', 'LeftForeArm', 0, 1, 0.05, 0], ['foreL', 'LeftForeArm', 'LeftHand', 0, 1, 0.042, 0], ['handL', 'LeftHand', 'LeftHandMiddle1', 0.3, 1.3, 0.04, 0],
  ['armR', 'RightArm', 'RightForeArm', 0, 1, 0.05, 0], ['foreR', 'RightForeArm', 'RightHand', 0, 0.72, 0.042, 0],
  ['thighL', 'LeftUpLeg', 'LeftLeg', 0, 1, 0.08, 0.16], ['shinL', 'LeftLeg', 'LeftFoot', 0, 1, 0.058, 0.16],
  ['thighR', 'RightUpLeg', 'RightLeg', 0, 1, 0.08, 0.16], ['shinR', 'RightLeg', 'RightFoot', 0, 1, 0.058, 0.16],
].filter(([, a, b]) => rig.get(a) && rig.get(b)).map(([name, a, b, t0, t1, r, minY]) => ({ name, a: rig.get(a), b: rig.get(b), t0, t1, pa: new THREE.Vector3(), pb: new THREE.Vector3(),
  cap: { name, ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, pax: 0, pay: 0, paz: 0, pbx: 0, pby: 0, pbz: 0, r, minY, off: false } }));
if (params.has('capScale')) for (const l of BODY) l.cap.r *= +params.get('capScale');
level.capsules = params.get('caps') === 'off' ? [] : BODY.map((l) => l.cap);
const bodyAt = new THREE.Vector3(); let bodyReady = false;
if (params.get('walls') === 'off' || params.has('wallsOnAt')) cable.sim.noWalls = true; // (test: without the fence crossing rule, or only from ?wallsOnAt=<s>)
if (params.has('capYield')) { const y = params.get('capYield').split(',').map(Number); cable.sim.capY0 = y[0]; cable.sim.capY1 = y[1]; }
// after the pose: where the bones have put each capsule
function updateLimbs() {
  for (const l of BODY) {
    l.a.getWorldPosition(_v); l.b.getWorldPosition(_v2);
    l.pa.lerpVectors(_v, _v2, l.t0); l.pb.lerpVectors(_v, _v2, l.t1);
  }
  bodyAt.copy(player.pos);
}
// before the cable's step: the capsules go with the body's move of this frame (the pose is from the last one)
function stepBody() {
  const dx = player.pos.x - bodyAt.x, dz = player.pos.z - bodyAt.z;
  const winding = cable.held && cable.windW > 0.05, busyR = player.reachW > 0.02 || player.throwT >= 0 || cable.selfOff > 0;
  for (const l of BODY) {
    const k = l.cap, x = l.pa.x + dx, z = l.pa.z + dz;
    const jump = !bodyReady || Math.hypot(x - k.ax, l.pa.y - k.ay, z - k.az) > 0.5; // (the first frame, a restart)
    k.pax = k.ax; k.pay = k.ay; k.paz = k.az; k.pbx = k.bx; k.pby = k.by; k.pbz = k.bz;
    k.ax = x; k.ay = l.pa.y; k.az = z; k.bx = l.pb.x + dx; k.by = l.pb.y; k.bz = l.pb.z + dz;
    if (jump) { k.pax = k.ax; k.pay = k.ay; k.paz = k.az; k.pbx = k.bx; k.pby = k.by; k.pbz = k.bz; }
    // (while a hand is on the cable, or reaching for it, or throwing it, its arm does not push the cable away)
    k.off = k.name === 'foreL' || k.name === 'handL' ? winding : k.name === 'foreR' ? busyR : k.name === 'armR' ? player.throwT >= 0 || cable.selfOff > 0 : false;
    if (cable.bodyOff > 0) k.off = true; // (just after a throw: the whole body lets the cable through, CABLE.throwBodyFree)
  }
  bodyReady = true;
}
const want = new THREE.Vector3(), moveDir = new THREE.Vector3(), throwVel = new THREE.Vector3(), throwDir = new THREE.Vector3(), handRight = new THREE.Vector3();
function throwVector() {
  const el = THREE.MathUtils.clamp(-cam.pitch + THROW.lift, -0.3, 1.25);
  throwDir.set(Math.sin(cam.yaw) * Math.cos(el), Math.sin(el), Math.cos(cam.yaw) * Math.cos(el));
  return throwVel.copy(throwDir).multiplyScalar(THROW.speed);
}
function updateArc() {
  arc.visible = land.visible = aiming && cable.held;
  if (!arc.visible) return;
  const h = 0.0225, k = Math.exp(-CABLE.damping * h);
  _v.copy(player.shoulder).addScaledVector(UP, 0.12).addScaledVector(player.fwd, 0.4);
  _v2.copy(throwVector());
  let m = 0;
  for (; m < ARC_N; m++) {
    arcPts[3 * m] = _v.x; arcPts[3 * m + 1] = _v.y; arcPts[3 * m + 2] = _v.z;
    if (m > 5 && (_v.y < 0.04 || level.sdf(_v.x, _v.y, _v.z, _n) < 0.05)) { m++; break; }
    _v2.y -= CABLE.gravity * h; _v2.multiplyScalar(k);
    _v.addScaledVector(_v2, h);
  }
  land.position.set(arcPts[3 * m - 3], Math.max(0.03, arcPts[3 * m - 2]), arcPts[3 * m - 1]);
  // the ribbon: two vertices a point, to either side across the line as the camera sees it
  const pos = arcGeo.attributes.position, col = arcGeo.attributes.color, cp = camera.position;
  for (let j = 0; j < m; j++) {
    const a = 3 * Math.max(0, j - 1), b = 3 * Math.min(m - 1, j + 1), c = 3 * j;
    _v.set(arcPts[b] - arcPts[a], arcPts[b + 1] - arcPts[a + 1], arcPts[b + 2] - arcPts[a + 2]);
    _v2.set(cp.x - arcPts[c], cp.y - arcPts[c + 1], cp.z - arcPts[c + 2]);
    const dist = _v2.length();
    _v.cross(_v2);
    const l = _v.length(), w = l > 1e-9 ? THREE.MathUtils.clamp(0.011 * dist, 0.035, 0.11) / l : 0; // (half its width)
    pos.setXYZ(2 * j, arcPts[c] + _v.x * w, arcPts[c + 1] + _v.y * w, arcPts[c + 2] + _v.z * w);
    pos.setXYZ(2 * j + 1, arcPts[c] - _v.x * w, arcPts[c + 1] - _v.y * w, arcPts[c + 2] - _v.z * w);
    const al = Math.min(1, j / 10) * Math.min(1, (m - 1 - j) / 3 + 0.4); // (it fades in from the hand)
    col.setW(2 * j, al); col.setW(2 * j + 1, al);
  }
  pos.needsUpdate = true; col.needsUpdate = true;
  arcGeo.setDrawRange(0, Math.max(0, m - 1) * 6);
}

function step(dt) {
  const inp = input.poll(dt);
  setDevice(inp.device);
  if (inp.restart) { restart(); return; }
  cam.yaw -= inp.lookX;
  cam.pitch = THREE.MathUtils.clamp(cam.pitch + inp.lookY, -1.1, 1.25);
  camAxes();
  if (inp.dir) moveDir.copy(inp.dir);
  else moveDir.set(Math.sin(cam.yaw), 0, Math.cos(cam.yaw)).multiplyScalar(inp.my).addScaledVector(_r, inp.mx);
  // (the touch AIM button is a toggle: it goes off by itself when the cable leaves the hand, thrown, dropped or
  // plugged in, so the next time you pick the cable up you are not already aiming)
  if (!cable.held && (input.touch.aim || input.aimLatch)) { input.touch.aim = false; input.aimLatch = false; document.getElementById('tAim')?.classList.remove('on'); }
  aiming = inp.aim && cable.held && !pending;

  // --- what the interact button would do here
  const S = level.socket.pos;
  const nearSocket = Math.hypot(player.pos.x - S.x, player.pos.z - S.z) < 1.45 && player.pos.z > S.z;
  let action = null, at = null, pick = -1;
  if (pending) { /* busy */ }
  // (Plug in is offered as soon as you are at the panel with the cable, plug in hand or not. Pressed while the
  // loose end is still being wound in, the hands finish that first and then plug it in: plugQueued.)
  else if (cable.held) { if (nearSocket && !plugQueued) { action = 'Plug in'; at = S; } }
  else if (cable.plugged) { if (nearSocket) { action = 'Unplug'; at = S; } }
  else {
    pick = cable.nearest(_v.set(player.pos.x, 0.5, player.pos.z).addScaledVector(player.fwd, 0.25), 1.25);
    if (pick >= 0) { action = 'Pick up cable'; at = cable.p(pick, _v2); }
  }
  if (plugQueued && (!cable.held || !nearSocket || pending)) plugQueued = false; // (walked away, dropped it)
  const plugNow = plugQueued && cable.canPlug();
  if (plugNow) plugQueued = false;
  if (inp.interact && !pending && action === 'Plug in' && !cable.canPlug()) { plugQueued = true; hint('Winding the cable in, then plugging it in.', 2.5); }
  else if ((inp.interact || plugNow) && !pending) {
    if (plugNow || action === 'Plug in') {
      // step up to the panel, reach the plug to the socket, push it in (fails if the cable has held the hand back)
      pending = { t: 0.5, stand: new THREE.Vector3(S.x + 0.14, 0, S.z + 0.42), timeout: 1.4, reach: S, face: Math.PI,
        fn: () => { if (cable.plugIn()) { mission.done = true; $('done').classList.add('on'); setObjective(); } else hint('The cable does not reach the panel.', 4); } };
    }
    else if (action === 'Unplug') { cable.unplug(player.handWant(want)); mission.done = false; $('done').classList.remove('on'); setObjective(); }
    else if (action === 'Pick up cable') {
      // bend down, take hold of it, stand up again (the hand reaches to the cable first, so it is lifted, not yanked)
      const i = pick;
      player.stoopTarget = 1; player.reachT = 0.62; cable.p(i, player.reachTo);
      pending = { t: 0.58, face: Math.atan2(player.reachTo.x - player.pos.x, player.reachTo.z - player.pos.z), fn: () => {
        player.stoopTarget = 0;
        cable.pickUp(i, player.handWant(want));
        if (!mission.picked) { mission.picked = true; setObjective(); hint(`${key(KEYS[device].aim)} to aim, ${key(KEYS[device].throw)} to throw the coil. ${key(KEYS[device].interact)} drops the cable.`, 7); }
      } };
    }
    else if (cable.held) cable.drop();
  }
  if (inp.throw && aiming && player.throwT < 0) { player.throwT = 0; throwDone = false; }
  if (player.throwT >= 0) {
    player.throwT += dt;
    if (!throwDone && player.throwT >= SWING.release) {
      throwDone = true;
      if (cable.held) { cable.throw(throwVector()); throwStat.t = simT; throwStat.plugZ = []; if (!mission.thrown) { mission.thrown = true; setObjective(); } }
    }
    if (player.throwT > SWING.end) player.throwT = -1;
  }
  if (pending?.stand) { // walking the last step to where the hands can do it
    moveDir.subVectors(pending.stand, player.pos).setY(0);
    const d = moveDir.length();
    if (d < 0.08 || (pending.timeout -= dt) <= 0) { pending.stand = null; moveDir.set(0, 0, 0); player.reachT = pending.t + 0.45; player.reachTo.copy(pending.reach); }
    else moveDir.multiplyScalar(Math.min(1, d * 2.2) / d * 0.55);
  } else if (pending) { moveDir.set(0, 0, 0); if ((pending.t -= dt) <= 0) { pending.fn(); pending = null; } }
  if (player.reachT > 0) player.reachT = Math.max(0, player.reachT - dt);

  // --- move, cable, pose
  // at the end of the cable the body turns so the cable runs off to its right and a little behind (the side of the
  // hand that holds it), instead of the arm being dragged round the back
  let face = pending && !pending.stand ? pending.face : null;
  if (face == null && cable.held && cable.ended && !aiming) {
    const ropeYaw = Math.atan2(cable.pullDir.x, cable.pullDir.z);
    let a = (ropeYaw - player.yaw) % (2 * Math.PI); if (a > Math.PI) a -= 2 * Math.PI; if (a < -Math.PI) a += 2 * Math.PI;
    face = ropeYaw - THREE.MathUtils.clamp(a, -2.45, -0.9);
  }
  // (While winding the cable in it does NOT turn to where the cable comes from any more: that point is a simulated
  // thing that swings about, and it turned the character through half a circle with no input at all. The body
  // only turns when you steer it; the hands reach for the cable from where they are.)
  player.move(dt, moveDir, { sprint: inp.sprint && !pending, run: pending ? 0 : inp.run || 0, gentle: inp.device === 'touch', aim: aiming, faceYaw: cam.yaw, drag: cable.held ? cable.tension : 0, speed: inp.speed ?? null, face, limit: cable.held ? cable.limit : null, soft: cable.held ? cable.soft : null });
  stepBody();
  player.handWant(want);
  if (wig.on) { // (test: shake the hand, 18 cm side to side at 2 Hz and 10 cm up and down at 3 Hz)
    wig.t += dt;
    const amp = params.has('wamp') ? +params.get('wamp') : 1;
    want.addScaledVector(player.left, amp * 0.18 * Math.sin(2 * Math.PI * 2 * wig.t)).addScaledVector(UP, amp * 0.1 * Math.sin(2 * Math.PI * 3 * wig.t));
  }
  // (busy: the hands stop winding only to throw or while stepping up to the panel / bending down. Aiming does NOT
  // stop it: the hands go on winding the loose end in while you aim, and only go to the throw's wind-up once done)
  cable.update(dt, want, player.shoulder, player, clampHand, player.palmL, player.gripAxis, player.throwT >= 0 || !!pending);
  if (demo && simT > 1) {
    // (only while the arm is really on the winding path, not on its way there from where the clip has it)
    if (cable.held && cable.windW > 0.6 && player.arms.every((a) => a.w > 0.9)) { const [c, who] = leftArmClear(); windClear.frames++; if (c < windClear.min) { windClear.min = c; windClear.t = simT; windClear.who = who; const rel = (v) => { const d = v.clone().sub(player.pos); return [d.dot(player.fwd), d.dot(player.left), d.y].map((x) => +x.toFixed(2)); }; const A = player.arms.find((a) => a.side === 1) || player.arms[0]; windClear.dbg = { palmL: rel(player.palmL), elbow: rel(rig.get('LeftForeArm').getWorldPosition(new THREE.Vector3())), wrist: rel(rig.get('LeftHand').getWorldPosition(new THREE.Vector3())), shoulder: rel(rig.get('LeftArm').getWorldPosition(new THREE.Vector3())), hips: rel(rig.get('Hips').getWorldPosition(new THREE.Vector3())), handR: rel(cable.hand), armW: player.arms.map((a) => +a.w.toFixed(2)), windW: +cable.windW.toFixed(2), phase: +(cable.windPhase % 1).toFixed(2), stoop: +player.stoop.toFixed(2), yawRate: +player.yawRate.toFixed(2) }; } }
    if (player.stoop > 0.05) windClear.pelvisMin = Math.min(windClear.pelvisMin, player.pelvisY);
  }
  if (demo && cable.held && cable.windW > 0.4 && moveDir.lengthSq() < 1e-6 && !pending) {
    if (yawWind.y0 == null) yawWind.y0 = player.yaw;
    let a = (player.yaw - yawWind.y0) % (2 * Math.PI); if (a > Math.PI) a -= 2 * Math.PI; if (a < -Math.PI) a += 2 * Math.PI;
    yawWind.max = Math.max(yawWind.max, Math.abs(a)); yawWind.frames++;
  }
  if (params.has('wallsOnAt') && simT >= +params.get('wallsOnAt')) cable.sim.noWalls = false;
  if (params.get('demo') === 'lights' && simT >= +(params.get('lightsAt') || 1) && !mission.done) { level.setPower(true); mission.done = true; }
  if (throwStat.t >= 0 && simT - throwStat.t < 3.01 && Math.round((simT - throwStat.t) * 60) % 15 === 0) { const q = cable.sim.pos, e = 3 * (cable.n - 1); throwStat.plugZ.push([+(simT - throwStat.t).toFixed(2), +q[e + 1].toFixed(2), +q[e + 2].toFixed(2)]); let f = 0; for (let i = 0; i < cable.n; i++) if (q[3 * i + 2] < -0.15) f++; throwStat.far = f; }
  if (demo && simT > 1) { // (how deep any point of the cable's centre line is inside a box of the level, sampled along each segment)
    const q = cable.sim.pos; let w = 0, wi = 0;
    for (let i = 0, a = 0; i < cable.n - 1; i++, a += 3) for (let k = 0; k < 4; k++) { const t = k / 4, d = -level.sdf(q[a] + (q[a + 3] - q[a]) * t, q[a + 1] + (q[a + 4] - q[a + 1]) * t, q[a + 2] + (q[a + 5] - q[a + 2]) * t, _n); if (d > w) { w = d; wi = i; } }
    boxPen.now = w; if (w > 0.03) boxPen.frames++; if (w > boxPen.max) { boxPen.max = w; boxPen.t = simT; boxPen.at = [q[3 * wi], q[3 * wi + 1], q[3 * wi + 2]].map((x) => +x.toFixed(2)); }
  }
  if (demo && simT > 1) { const [c, x] = fenceCrossing(); fenceCut.now = c; if (c > 0.03) fenceCut.frames++; if (c > fenceCut.max) { fenceCut.max = c; fenceCut.t = simT; fenceCut.x = x; } }
  if (demo && simT > 1) { // (test: how deep the cable is inside the body's colliders)
    const [pen, who] = bodyPen();
    penStat.cnt++; penStat.sum += pen;
    if (pen > 0.02) penStat.frames++;
    if (pen > penStat.max) { penStat.max = pen; penStat.t = simT; penStat.who = who; }
  }
  // the cable may have held the body back: the gait must see the speed it really has, not the one it wanted
  player.speed = Math.hypot(player.vel.x, player.vel.z);
  player.strain = cable.held && cable.ended ? Math.min(1, 0.35 + moveDir.length()) : 0;
  // what the arms do with the cable: winding it in (hand over hand), and turning to it when it has run out
  const W = player.wind;
  W.w = cable.held ? cable.windW : 0; W.phase = cable.windPhase; W.split = GATHER;
  // (where the left hand goes out to: toward where the cable comes from, kept to its own comfortable side, out to
  // the left, forward and a little down, so every pull is a full one)
  if (W.w > 0.01) {
    _v.copy(cable.feedDir).multiplyScalar(0.45).addScaledVector(player.left, 0.7).addScaledVector(player.fwd, 0.5).addScaledVector(UP, -0.35).normalize();
    W.a.copy(cable.hand).addScaledVector(_v, 0.7); W.b.copy(cable.hand);
  }
  player.tugAcc = cable.held && cable.soft.on ? cable.soft.acc : 0;
  if (tugLog && cable.held && simT > 3 && tugLog.length < 400 && Math.round(simT * 60) % 3 === 0) tugLog.push([+simT.toFixed(2), +player.pos.x.toFixed(3), +cable.give.toFixed(3), +(cable.tugStretch || 0).toFixed(3), +cable.soft.acc.toFixed(1), +player.vel.x.toFixed(2), cable.limit.on ? 1 : 0, +player.tug.toFixed(2), +cable.slack.toFixed(3)]);
  player.pull.w = cable.held ? Math.max(0, (cable.tension - 0.3) / 0.7) : 0;
  player.pull.yaw = Math.atan2(cable.pullDir.x, cable.pullDir.z);
  player.pull.dir = cable.pullDir;
  player.gait(dt);
  // (cable.hand is the hand's smoothed place whether it holds the cable or not)
  const useHand = cable.held || player.reachW > 0.02 || player.throwT >= 0 ? cable.hand : null;
  player.pose(dt, useHand, cam.yaw);
  cable.draw();
  updateLimbs();
  { const S_ = cable.sim, v = S_.speeds().max; if (simT > 1 && v > peakV) { peakV = v; peakVt = simT; let bi = 0, bv = 0; for (let i = 0; i < S_.n; i++) { const q = Math.hypot(S_.vel[3 * i], S_.vel[3 * i + 1], S_.vel[3 * i + 2]); if (q > bv) { bv = q; bi = i; } } window.__peak = { i: bi, v: [S_.vel[3 * bi], S_.vel[3 * bi + 1], S_.vel[3 * bi + 2]].map((x) => +x.toFixed(1)), y: +S_.pos[3 * bi + 1].toFixed(3), g: cable.g, tail: cable.tail, held: cable.held, deepMm: Math.round((S_.capDeepMax || 0) * 1000), who: level.capsules[S_.capDeepWho]?.name, at: S_.capDeepAt, reach: +player.reachW.toFixed(2) }; } S_.capDeepMax = 0; } // (test: the fastest the cable ever moved)
  // (test: how restless the coil is: RMS speed of the coiled particles relative to the hand, averaged over ~1 s)
  if (cable.held && cable.tail - cable.g > 3 && dt > 0) {
    const q = cable.sim.pos, hv = _v.subVectors(cable.hand, coilHandPrev).multiplyScalar(1 / dt);
    let sum = 0, mx = 0, cnt = 0;
    for (let i = cable.g + 1; i < cable.tail; i++) {
      const vx = (q[3 * i] - coilPrev[3 * i]) / dt - hv.x, vy = (q[3 * i + 1] - coilPrev[3 * i + 1]) / dt - hv.y, vz = (q[3 * i + 2] - coilPrev[3 * i + 2]) / dt - hv.z, v2 = vx * vx + vy * vy + vz * vz;
      sum += v2; cnt++; if (v2 > mx) mx = v2;
    }
    const rms = Math.sqrt(sum / cnt);
    coilRms += (rms - coilRms) * Math.min(1, dt * 2); coilMax += (Math.sqrt(mx) - coilMax) * Math.min(1, dt * 2);
  }
  coilPrev.set(cable.sim.pos); coilHandPrev.copy(cable.hand);
  // (test: how smoothly the hands move. Palm positions in the body's own frame; speed, acceleration and the turning
  // rate of the hand bones, peak and RMS, from 1 s on.)
  // (test: the body's fastest move in one frame, as a speed, and the most stretched cable segment within 8 particles
  // of the hand while it is held: a teleport or a stretched cable shows here)
  if (dt > 0) {
    if (jumpStat.has) { const sp = Math.hypot(player.pos.x - jumpStat.p.x, player.pos.z - jumpStat.p.z) / dt; if (sp > jumpStat.max) { jumpStat.max = sp; jumpStat.t = simT; } }
    jumpStat.p.copy(player.pos); jumpStat.has = true;
    if (cable.held) for (let i = Math.max(0, cable.g - 8), q = cable.sim.pos; i < Math.min(cable.n - 1, cable.tail + 8); i++) {
      const r = Math.hypot(q[3 * i + 3] - q[3 * i], q[3 * i + 4] - q[3 * i + 1], q[3 * i + 5] - q[3 * i + 2]) / cable.rest;
      if (r > segStat.max) { segStat.max = r; segStat.t = simT; segStat.i = i; segStat.g = cable.g; }
    }
  }
  // (test: while the loose end is being reeled in: the fastest any of it moved, the fastest it moved SIDEWAYS (across
  // the line to the hand: the whip), the plug's top speed, and how unevenly the reel pulled)
  if (cable.held && cable.tail < cable.n && dt > 0) {
    const q = cable.sim.pos, v = cable.sim.vel, H = cable.hand;
    let betw = 0;
    for (let i = cable.tail + 1; i < cable.grab; i++) betw = Math.max(betw, Math.hypot(v[3 * i], v[3 * i + 1], v[3 * i + 2]));
    if (betw > reelStat.betw) reelStat.betw = betw; // (the piece between the two hands, apart from the loose end)
    for (let i = Math.max(cable.tail, cable.grab) + 1; i < cable.n; i++) {
      const vx = v[3 * i], vy = v[3 * i + 1], vz = v[3 * i + 2], sp = Math.hypot(vx, vy, vz);
      let dx = H.x - q[3 * i], dz = H.z - q[3 * i + 2]; const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
      const side = Math.abs(vx * -dz + vz * dx);
      if (sp > reelStat.max) { reelStat.max = sp; reelStat.tMax = simT; reelStat.who = [i - cable.tail, +q[3 * i + 1].toFixed(2), +vx.toFixed(1), +vy.toFixed(1), +vz.toFixed(1), +cable.windW.toFixed(2), cable.g, cable.tail, cable.passing ? 1 : 0]; }
      if (side > reelStat.side) { reelStat.side = side; reelStat.tSide = simT; }
      if (i === cable.n - 1 && sp > reelStat.plug) reelStat.plug = sp;
    }
    { // (how steadily the cable comes: the speed of the particle 1 m beyond the hands, and how fast that speed changes)
      const j = Math.min(cable.n - 1, Math.max(cable.tail, cable.grab) + 10), sp = Math.hypot(v[3 * j], v[3 * j + 1], v[3 * j + 2]);
      if (reelStat.fn > 30 && (!('flowV' in cable) || (cable.engaged && cable.flowV > 0.85 * CABLE.flow))) { const acc = Math.abs(sp - reelStat.fs) / dt; reelStat.fAccSum += acc * acc; reelStat.fSum += sp; reelStat.fSq += sp * sp; reelStat.fCnt++; if (acc > reelStat.fAccMax) reelStat.fAccMax = acc; }
      reelStat.fs = sp; reelStat.fn++;
    }
    const rv = cable.reelV, ra = Math.abs(rv - reelStat.rv) / dt;
    if (reelStat.n++ > 2 && ra > reelStat.acc) reelStat.acc = ra;
    reelStat.rv = rv;
  }
  // (test: while the coil is being let out as the character walks away: how steadily the cable just outside the hand
  // moves (the particle 0.5 m out: how fast its speed changes), the coil's fastest particle relative to the hand, and
  // the most stretched or squeezed segment at the hand)
  if (cable.held && cable.tail === cable.n && cable.g < cable.tail - 1 && player.speed > 1 && dt > 0) {
    // (each particle's own acceleration, from its own velocity a frame ago: the free ones 0.2 to 1.2 m outside the hand)
    const q = cable.sim.pos, v = cable.sim.vel;
    if (payStat.n++ > 3) for (let i = Math.max(1, cable.g - 12); i <= cable.g - 2; i++) {
      const acc = Math.hypot(v[3 * i] - payVel[3 * i], v[3 * i + 1] - payVel[3 * i + 1], v[3 * i + 2] - payVel[3 * i + 2]) / dt;
      payStat.sum += acc * acc; payStat.cnt++; if (acc > payStat.max) payStat.max = acc;
      const k = cable.g - i; payStat.byK[k] = (payStat.byK[k] || 0) + acc * acc; payStat.nK[k] = (payStat.nK[k] || 0) + 1;
    }
    for (let i = Math.max(0, cable.g - 3); i < Math.min(cable.n - 1, cable.g + 3); i++) {
      const r = Math.hypot(q[3 * i + 3] - q[3 * i], q[3 * i + 4] - q[3 * i + 1], q[3 * i + 5] - q[3 * i + 2]) / cable.rest;
      payStat.segMax = Math.max(payStat.segMax, r); payStat.segMin = Math.min(payStat.segMin, r);
    }
    const hv = _v.subVectors(cable.hand, payStat.hand).multiplyScalar(1 / dt);
    for (let i = cable.g + 1; i < cable.tail; i++) payStat.coil = Math.max(payStat.coil, Math.hypot(v[3 * i] - hv.x, v[3 * i + 1] - hv.y, v[3 * i + 2] - hv.z));
  } else payStat.n = 0;
  payStat.hand.copy(cable.hand); payVel.set(cable.sim.vel);
  if (TRACE && simT >= TRACE[0] && simT <= TRACE[1]) { // (test: ?trace=t0,t1 lists the right hand frame by frame)
    const pm = player.palmR, f = (v) => +v.toFixed(3);
    traceRows.push([f(simT), f((pm.x - player.pos.x) * player.left.x + (pm.z - player.pos.z) * player.left.z), f(pm.y), f((pm.x - player.pos.x) * player.fwd.x + (pm.z - player.pos.z) * player.fwd.z),
      f(cable.handT.distanceTo(cable.hand)), f(cable.slack), cable.taut ? 1 : 0, cable.ended ? 1 : 0, f(cable.blocked), f(player.pos.x), f(player.pos.z), f(player.yaw), f(player.speed), f(cable.pull.length()), '| miss', f(pm.distanceTo(cable.hand)), 'flip', player.arms[1].flip, 'w', f(player.arms[1].w), 'reach', f(pm.distanceTo(player.shoulder)), 'give', f(cable.give), 'stoop', f(player.stoop), 'strain', f(player.strainW)].join(' '));
  }
  if (dt > 0) for (const A of armStat) {
    const pm = A.arm.palm, lx = (pm.x - player.pos.x) * player.left.x + (pm.z - player.pos.z) * player.left.z, lz = (pm.x - player.pos.x) * player.fwd.x + (pm.z - player.pos.z) * player.fwd.z;
    _v.set(lx, pm.y, lz);
    A.arm.hand.getWorldQuaternion(_sq);
    _sq.premultiply(_sq2.copy(player.rootQ).invert());
    if (A.n > 1 && simT > 1) {
      _v2.subVectors(_v, A.p).multiplyScalar(1 / dt);
      const acc = _v2.distanceTo(A.v) / dt, spd = _v2.length(), rot = 2 * Math.acos(Math.min(1, Math.abs(_sq.dot(A.q)))) / dt;
      if (acc > A.maxA) { A.maxA = acc; A.tA = simT; }
      if (acc > 150) { const k = Math.round(simT * 5) / 5; A.ev[k] = Math.max(A.ev[k] || 0, Math.round(acc)); }
      A.maxV = Math.max(A.maxV, spd); A.sumA += acc * acc; A.cnt++;
      if (rot > A.maxR) { A.maxR = rot; A.tR = simT; }
      A.v.copy(_v2);
    } else if (A.n > 0) A.v.subVectors(_v, A.p).multiplyScalar(1 / dt);
    A.p.copy(_v); A.q.copy(_sq); A.n++;
  }
  if (wig.on) for (let i = 0, q = cable.sim.pos; i < cable.n; i++) {
    const d = Math.hypot(q[3 * i] - wig.p0[3 * i], q[3 * i + 1] - wig.p0[3 * i + 1], q[3 * i + 2] - wig.p0[3 * i + 2]);
    if (d > wig.max[i]) wig.max[i] = d;
  }

  // --- mission hints
  if (cable.held && cable.ended && !mission.done) {
    mission.shortT += dt;
    if (mission.shortT > 0.5 && mission.hintT <= 0) { hint(player.pos.z > 0.3 && !mission.thrown ? 'End of the cable.' : 'The cable is too short to go round through the gate. Throw it over the fence.', 6); mission.shortT = 0; }
  }
  if (mission.hintT > 0 && (mission.hintT -= dt) <= 0) $('hint').classList.remove('on');

  // --- camera, light, overlays
  placeCamera(dt, false);
  camera.updateMatrixWorld(); // (so what is put on the screen below, the prompt and the tutorial arrow, is where the camera is NOW, not a frame ago)
  // (the power: lamps flicker on, then the whole yard brightens)
  level.updateLights(dt);
  { const k = level.power, mix = (r) => r[0] + (r[1] - r[0]) * k;
    scene.environmentIntensity = mix(LIT.env); hemi.intensity = mix(LIT.hemi); sun.intensity = mix(LIT.sun); renderer.toneMappingExposure = baseExposure * mix(LIT.exposure); }
  sun.target.position.set(player.pos.x, 0, player.pos.z);
  sun.position.copy(sun.target.position).add(SUN_OFF);
  updateArc();
  setPrompt(action, at || S);
  updateTut();
  document.body.classList.toggle('aiming', aiming);
  document.body.classList.toggle('holding', cable.held);
}

function resize() {
  renderer.setSize(innerWidth, innerHeight);
  if (typeof placeStick === 'function') placeStick();
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  if (typeof updateTut === 'function' && cable) updateTut(); // (the arrow stays on the cable when the window changes size)
}
addEventListener('resize', resize);
resize();
if (params.get('device') === 'touch') input.device = 'touch'; // (test: the touch layout on a desktop browser)
setDevice(input.device);
setObjective();
player.gait(1 / 60); player.pose(1 / 60, null, cam.yaw);
cable.draw();
placeCamera(0, true);

const hud = $('hud');
let last = performance.now(), fpsT = 0, frames = 0, frameNo = 0;
const PROBE_AT = +params.get('probe') || 0, dts = [];
let nanResets = 0;
function frame(now) {
  // the first rAF timestamp can be EARLIER than the performance.now() taken at start-up: a negative (or zero) step
  // would put NaN into the simulation, so such a frame is drawn but not stepped
  let dt = Math.min(1 / 30, (now - last) / 1000); last = now;
  if (DEMO) dt = 1 / 60;
  if (dts.length < 6) dts.push(+dt.toFixed(5));
  if (!frozen && dt > 1e-4) {
    try { step(dt); } catch (e) { frozen = true; window.jserr?.(e.stack || String(e)); throw e; }
    // safety net: if anything ever goes non-finite, start the level again instead of showing an empty screen
    if (!Number.isFinite(player.pos.x + player.pos.z + player.pelvisY + player.speed + camera.position.x + cable.hand.x)) { nanResets++; restart(); }
    simT += dt;
    if (simT >= FREEZE) { frozen = true; probe(); }
  }
  renderer.render(scene, camera);
  if (PROBE_AT && ++frameNo === PROBE_AT) probe(); // ?probe=N: report the state after N frames of the REAL loop
  // (the frame rate from the real clock: dt is capped at 1/30 s, so counting it never showed less than 30 fps)
  frames++; fpsT += Math.max(0, Math.min(0.5, (now - (frame.prev ?? now)) / 1000)); frame.prev = now;
  if (fpsT > 0.5) {
    const fps = frames / fpsT;
    hud.textContent = `${fps.toFixed(0)} fps\ncable out ${cable.outLen.toFixed(1)} / ${CABLE.length.toFixed(0)} m${cable.held ? `  ·  coil ${cable.coilLen.toFixed(1)} m` : ''}\n${cable.plugged ? 'plugged in' : cable.held ? (cable.ended ? 'END OF CABLE' : 'carrying') : 'on the ground'}  ·  ${player.speed.toFixed(1)} m/s`;
    frames = 0; fpsT = 0;
  }
  requestAnimationFrame(frame);
}
// ?demo&t=<s>: headless Chrome only runs a few animation frames on its virtual clock, so the whole run up to t is
// stepped here in one go; the frame loop then only draws the frozen result
if (DEMO && Number.isFinite(FREEZE)) {
  // (?fps=30: the test steps at that frame rate instead of 60, as a slow device does)
  const TDT = 1 / (+params.get('fps') || 60);
  try { while (simT < FREEZE) { step(TDT); simT += TDT; } } catch (e) { window.jserr?.(e.stack || String(e)); }
  frozen = true;
  setTimeout(probe, 0);
  // ?view=x,y,z,tx,ty,tz: the camera at x,y,z looking at tx,ty,tz (for looking at the level's props)
  if (params.has('view')) {
    const v = params.get('view').split(',').map(Number);
    camera.position.set(v[0], v[1], v[2]); camera.fov = 50; camera.updateProjectionMatrix(); camera.lookAt(v[3], v[4], v[5]);
    for (const id of ['hint', 'tut', 'prompt']) document.getElementById(id)?.classList.remove('on');
  }
  // ?closeup=R|L|coil[,dist]: look at a hand (or the coil) from close by, for judging grips
  if (params.has('closeup')) {
    const [what, dist] = params.get('closeup').split(','), whole = /^(body|side|back)$/.test(what), d = +dist || (whole ? 2.4 : 0.55);
    const at = what === 'L' ? player.palmL.clone() : player.palmR.clone();
    if (what === 'coil') at.y -= 0.22;
    const side = what === 'L' ? 1 : -1;
    camera.position.copy(at).addScaledVector(player.left, side * d * (what === 'coil' ? 1.6 : 0.9)).addScaledVector(player.fwd, d * 0.75).addScaledVector(UP, d * 0.35);
    // (body | side | back: the whole character, from the front, its left or behind: for judging the colliders)
    if (whole) { at.copy(player.pos); at.y += 0.92; camera.position.copy(at).addScaledVector(what === 'side' ? player.left : player.fwd, what === 'back' ? -d : d).addScaledVector(UP, 0.2); }
    camera.fov = 45; camera.updateProjectionMatrix();
    camera.lookAt(at);
    document.getElementById('hint').classList.remove('on');
  }
}
requestAnimationFrame(frame);

// ?selftest: drives the real keyboard / mouse handlers (not the autopilot) and reports which way things went
if (params.has('selftest')) {
  const key = (type, code) => dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
  const run = (n) => { for (let i = 0; i < n; i++) step(1 / 60); };
  const res = {}, P0 = player.pos.clone();
  try {
    key('keydown', 'KeyW'); run(60); key('keyup', 'KeyW'); run(30);
    res.W_moves_north = +(P0.z - player.pos.z).toFixed(2);            // forward = away from the camera (north at spawn)
    const p1 = player.pos.clone();
    key('keydown', 'KeyD'); run(60); key('keyup', 'KeyD'); run(30);
    res.D_moves_east = +(player.pos.x - p1.x).toFixed(2);
    camera.updateMatrixWorld();
    const a = p1.clone().setY(1).project(camera), b = player.pos.clone().setY(1).project(camera);
    res.D_goes_screen_right = b.x > a.x;
    input.locked = true;
    const y0 = cam.yaw, pt0 = cam.pitch;
    dispatchEvent(new MouseEvent('mousemove', { movementX: 200, movementY: 100 })); run(2);
    camAxes();
    res.mouse_right_turns_right = _f.clone().cross(new THREE.Vector3(Math.sin(y0), 0, Math.cos(y0))).y > 0; // old forward is to the left of the new one
    res.mouse_down_looks_down = cam.pitch > pt0;
    // walk to the cable, pick it up with E, aim with the right button, throw with the left
    cam.yaw = Math.PI; cam.pitch = 0.1;
    const tgt = cable.p(60, new THREE.Vector3());
    for (let i = 0; i < 600 && Math.hypot(tgt.x - player.pos.x, tgt.z - player.pos.z) > 0.5; i++) {
      cam.yaw = Math.atan2(tgt.x - player.pos.x, tgt.z - player.pos.z);
      key('keydown', 'KeyW'); run(1);
    }
    key('keyup', 'KeyW'); run(20);
    key('keydown', 'KeyE'); key('keyup', 'KeyE'); run(90);
    res.winding_hands = +cable.windW.toFixed(2); // > 0: the hand-over-hand animation is running
    for (let i = 0; i < 900 && !cable.plugInHand; i++) run(1); // until the loose end is all in the coil
    run(20);
    res.E_picks_up = cable.held; res.coil_after_pickup = +cable.coilLen.toFixed(1);
    cam.yaw = Math.PI; cam.pitch = -0.4;
    const how = params.get('selftest'); // '' (hold the right button, click the left), 'pad' (a quick right click, then the left: a touchpad), 'keys' (Q, then Space)
    res.how = how || 'hold';
    if (how === 'pad') { canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true })); dispatchEvent(new MouseEvent('mouseup', { button: 2 })); run(30); }
    else if (how === 'keys') { key('keydown', 'KeyQ'); key('keyup', 'KeyQ'); run(30); }
    else { canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true })); run(30); }
    res.RMB_aims = aiming; res.arc_visible = arc.visible;
    if (how === 'keys') { key('keydown', 'Space'); key('keyup', 'Space'); run(40); }
    else { canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true })); run(40); dispatchEvent(new MouseEvent('mouseup', { button: 0 })); }
    if (!how) dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    run(120);
    res.LMB_throws = !cable.held && mission.thrown;
    res.aim_off_after = !aiming && !input.aimLatch; // (the aim toggle goes off when the coil has left the hand)
    res.plug_after_throw = cable.p(cable.n - 1, new THREE.Vector3()).toArray().map((v) => +v.toFixed(2));
  } catch (e) { res.error = e.stack || String(e); }
  const pre = document.createElement('pre');
  pre.id = 'probe'; pre.style.display = 'none'; pre.textContent = JSON.stringify(res);
  document.body.appendChild(pre);
  frozen = true;
}

// test hooks
// (test: the deepest any free piece of the cable is inside one of the body's colliders right now, in metres, and
// which collider. Closest distance of a cable segment to the collider's axis, against the two radii.)
function bodyPen() {
  const q = cable.sim.pos, w = cable.sim.w, rad = cable.sim.rad, caps = level.capsules, st = [0, 0];
  let worst = 0, who = -1;
  for (let i = 0, a = 0; i < cable.n - 1; i++, a += 3) {
    if (w[i] === 0 || w[i + 1] === 0) continue;
    const ux = q[a + 3] - q[a], uy = q[a + 4] - q[a + 1], uz = q[a + 5] - q[a + 2];
    for (let c = 0; c < caps.length; c++) {
      const k = caps[c];
      if (k.off) continue;
      const d2 = closestSegSeg(q[a], q[a + 1], q[a + 2], ux, uy, uz, k.ax, k.ay, k.az, k.bx - k.ax, k.by - k.ay, k.bz - k.az, st);
      if (k.minY && q[a + 1] + uy * st[0] < k.minY) continue;
      const pen = k.r + Math.min(rad[i], rad[i + 1]) - Math.sqrt(d2);
      if (pen > worst) { worst = pen; who = c; }
    }
  }
  return [worst, who];
}

// (test: how many pairs of cable segments overlap right now, and the deepest overlap in mm. Segments held in a fist
// and neighbours along the cable are left out, as in the solver.)
function selfOverlap() {
  const q = cable.sim.pos, w = cable.sim.w, m = cable.n - 1, D = 2 * CABLE.radius;
  let count = 0, worst = 0;
  const P = (i) => new THREE.Vector3(q[3 * i], q[3 * i + 1], q[3 * i + 2]);
  const sa = new THREE.Line3(), sb = new THREE.Line3(), c1 = new THREE.Vector3(), c2 = new THREE.Vector3();
  for (let i = 0; i < m; i++) {
    if (w[i] === 0 || w[i + 1] === 0) continue;
    sa.set(P(i), P(i + 1));
    for (let j = i + 3; j < m; j++) {
      if (w[j] === 0 || w[j + 1] === 0) continue;
      sb.set(P(j), P(j + 1));
      // closest distance of two segments by sampling (good to a few mm: this is only a check)
      let best = 1e9;
      for (let k = 0; k <= 8; k++) { sa.at(k / 8, c1); sb.closestPointToPoint(c1, true, c2); best = Math.min(best, c1.distanceTo(c2)); sb.at(k / 8, c1); sa.closestPointToPoint(c1, true, c2); best = Math.min(best, c1.distanceTo(c2)); }
      if (best < D - 0.004) { count++; worst = Math.max(worst, D - best); }
    }
  }
  return [count, Math.round(worst * 1000)];
}
function probe() {
  const pre = document.createElement('pre');
  pre.id = 'probe'; pre.style.display = 'none';
  const P = (v) => [v.x, v.y, v.z].map((x) => +x.toFixed(2));
  const e = cable.p(cable.n - 1, new THREE.Vector3());
  let worst = 0, worstI = 0, vI = 0, vM = 0;
  for (let i = 0; i < cable.n - 1; i++) {
    const q = cable.sim.pos, d = Math.hypot(q[3 * i + 3] - q[3 * i], q[3 * i + 4] - q[3 * i + 1], q[3 * i + 5] - q[3 * i + 2]) / cable.rest;
    if (Math.abs(d - 1) > Math.abs(worst - 1) || i === 0) { worst = d; worstI = i; }
    const v = Math.hypot(cable.sim.vel[3 * i], cable.sim.vel[3 * i + 1], cable.sim.vel[3 * i + 2]); if (v > vM) { vM = v; vI = i; }
  }
  let north = 0; for (let i = 0; i < cable.n; i++) if (cable.sim.pos[3 * i + 2] < -0.15) north++;
  const shake = {};
  for (const m of [0.5, 1, 2, 3, 5, 7, 9, 11, 13]) { const i = cable.n - 1 - Math.round(m / cable.rest); if (i > 0) shake[m + 'm'] = Math.round(wig.max[i] * 1000); }
  const arms = {};
  for (const A of armStat) arms[A.arm.n] = { maxV: +A.maxV.toFixed(1), maxA: Math.round(A.maxA), atA: +A.tA.toFixed(2), rmsA: +Math.sqrt(A.sumA / (A.cnt || 1)).toFixed(1), maxTurn: Math.round(A.maxR * 57.3), atTurn: +A.tR.toFixed(2), over150: A.ev };
  // (test: how straight the cable is between the generator and the hand: the furthest any particle is from the straight
  // line between the two, and how much longer the cable's real shape is than that line)
  const taut = (() => {
    const q = cable.sim.pos, gI = cable.held ? cable.g : cable.n - 1, A = new THREE.Vector3(q[0], q[1], q[2]), B = new THREE.Vector3(q[3 * gI], q[3 * gI + 1], q[3 * gI + 2]);
    const L = new THREE.Line3(A, B), c = new THREE.Vector3(), pt = new THREE.Vector3();
    let dev = 0, len = 0, onFloor = 0;
    for (let i = 1; i <= gI; i++) {
      pt.set(q[3 * i], q[3 * i + 1], q[3 * i + 2]);
      dev = Math.max(dev, L.closestPointToPoint(pt, true, c).distanceTo(pt));
      len += Math.hypot(q[3 * i] - q[3 * i - 3], q[3 * i + 1] - q[3 * i - 2], q[3 * i + 2] - q[3 * i - 1]);
      if (pt.y < 0.06) onFloor++;
    }
    return { offLine: +dev.toFixed(2), shapeSlack: +(len - A.distanceTo(B)).toFixed(3), onFloorM: +(onFloor * cable.rest).toFixed(1), span: +A.distanceTo(B).toFixed(2) };
  })();
  const V3 = (v) => [v.x, v.y, v.z].map((x) => +x.toFixed(2));
  const dbgEnd = cable.held ? { hand: V3(cable.hand), handT: V3(cable.handT), pinPt: V3(cable.pinPt), pg: V3(cable.p(cable.g, new THREE.Vector3())), pg1: V3(cable.p(cable.g - 1, new THREE.Vector3())),
    give: +cable.give.toFixed(3), pull: V3(cable.pull), gPos: +cable.gPos.toFixed(2), slackToHandT: +cable.slackTo(cable.handT).toFixed(3), slackToPg: +cable.slackTo(cable.p(cable.g, new THREE.Vector3())).toFixed(3),
    pinBase: V3(cable.pinBase), gOff: V3(cable.gOff), gripOff: V3(cable.gripOff), outDir: V3(cable.outDir), g: cable.g, tail: cable.tail, n: cable.n, windW: +cable.windW.toFixed(2), gFeed: +(cable.gFeed||0).toFixed(2), windingIn: cable.windingIn, limitOn: cable.limit.on, lpalm: cable._lp ? V3(cable._lp) : null, way: V3(cable.way), pts: cable._pts ? cable._pts.slice(0, 6).map(V3) : null, soft: cable.soft.on ? +cable.soft.vmax.toFixed(2) : null, tension: +cable.tension.toFixed(2), shoulder: V3(player.shoulder) } : null;
  const bonesDbg = {};
  for (const nm of ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'HeadTop_End', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandMiddle1', 'RightArm', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase']) {
    const b = rig.get(nm); bonesDbg[nm] = b ? V3(b.getWorldPosition(new THREE.Vector3()).sub(player.pos)) : null;
  }
  const bodyPenNow = bodyPen();
  const reelDbg = { tail: cable.tail, n: cable.n, grab: cable.grab, cPos: +(cable.cPos || 0).toFixed(1), tPos: +(cable.tPos || 0).toFixed(1), engaged: cable.engaged, reelOn: cable.reelOn, plugInHand: cable.plugInHand, settle: +cable.settle.toFixed(2), palmDist: +player.palmL.distanceTo(cable.hand).toFixed(3), flowV: +(cable.flowV || 0).toFixed(2), reelEase: +(cable.reelEase || 0).toFixed(2), windPhase: +(cable.windPhase % 1).toFixed(2), windW: +cable.windW.toFixed(2) };
  // (test: the cable where it lies on top of the fence: how many particles, their x range and height)
  const fenceTop = { n: 0, x0: 99, x1: -99, yMin: 99, yMax: 0 };
  for (let i = 0; i < cable.n; i++) { const q = cable.sim.pos, x = q[3 * i], y = q[3 * i + 1], z = q[3 * i + 2]; if (Math.abs(z) < 0.13 && y > 2.5) { fenceTop.n++; fenceTop.x0 = +Math.min(fenceTop.x0, x).toFixed(3); fenceTop.x1 = +Math.max(fenceTop.x1, x).toFixed(3); fenceTop.yMin = +Math.min(fenceTop.yMin, y).toFixed(3); fenceTop.yMax = +Math.max(fenceTop.yMax, y).toFixed(3); } }
  pre.textContent = JSON.stringify({ plugQ: { queued: plugQueued, plugInHand: cable.plugInHand, tail: cable.tail, coil: +cable.coilLen.toFixed(2), prompt: $('prompt').classList.contains('on') ? $('prompt').textContent : null }, throwStat, yawWind: { maxDeg: +(yawWind.max * 180 / Math.PI).toFixed(1), frames: yawWind.frames }, boxPen: { maxMm: Math.round(boxPen.max * 1000), at: +boxPen.t.toFixed(2), where: boxPen.at, frames: boxPen.frames, nowMm: Math.round(boxPen.now * 1000) }, fenceCut: { maxMm: Math.round(fenceCut.max * 1000), at: +fenceCut.t.toFixed(2), x: +fenceCut.x.toFixed(2), frames: fenceCut.frames, nowMm: Math.round(fenceCut.now * 1000) }, fenceTop, reelDbg, windClear: { minMm: Math.round(windClear.min * 1000), at: +windClear.t.toFixed(2), who: windClear.who, frames: windClear.frames, dbg: windClear.dbg, pelvisMin: +windClear.pelvisMin.toFixed(2) }, tugLog, peak: window.__peak, peakVt: +peakVt.toFixed(2), bodyPen: { maxMm: Math.round(penStat.max * 1000), at: +penStat.t.toFixed(2), who: level.capsules[penStat.who]?.name ?? penStat.who, solverMm: Math.round((cable.sim.capDeep || 0) * 1000), framesOver2cm: penStat.frames, meanMm: penStat.cnt ? +(penStat.sum / penStat.cnt * 1000).toFixed(1) : 0, nowMm: Math.round(bodyPenNow[0] * 1000) }, bonesDbg, dbgEnd, taut, pay: payStat.cnt ? { frames: payStat.cnt, rmsAccel: Math.round(Math.sqrt(payStat.sum / payStat.cnt)), maxAccel: Math.round(payStat.max), segMax: +payStat.segMax.toFixed(2), segMin: +payStat.segMin.toFixed(2), coilMaxRel: +payStat.coil.toFixed(1), rmsByDistance: Object.fromEntries(Object.keys(payStat.byK).map((k) => [k, Math.round(Math.sqrt(payStat.byK[k] / payStat.nK[k]))])) } : null, reel: { looseMax: +reelStat.max.toFixed(1), at: +reelStat.tMax.toFixed(2), sideMax: +reelStat.side.toFixed(1), atSide: +reelStat.tSide.toFixed(2), flow1m: reelStat.fCnt ? { mean: +(reelStat.fSum / reelStat.fCnt).toFixed(2), sd: +Math.sqrt(Math.max(0, reelStat.fSq / reelStat.fCnt - (reelStat.fSum / reelStat.fCnt) ** 2)).toFixed(2), rmsAccel: +Math.sqrt(reelStat.fAccSum / reelStat.fCnt).toFixed(0), maxAccel: Math.round(reelStat.fAccMax) } : null, plugMax: +reelStat.plug.toFixed(1), betweenHandsMax: +reelStat.betw.toFixed(1), who: reelStat.who, reelAccel: Math.round(reelStat.acc) }, bodyJump: [+jumpStat.max.toFixed(1), +jumpStat.t.toFixed(2)], handSeg: [+segStat.max.toFixed(2), +segStat.t.toFixed(2), segStat.i - segStat.g], trace: traceRows, arms, shake, selfHits: cable.sim.selfHits, overlap: selfOverlap(), coilRms: +coilRms.toFixed(3), coilMax: +coilMax.toFixed(2), worstSeg: [worstI, +worst.toFixed(2)], fastest: [vI, +vM.toFixed(1)], passes: cable.pass.filter((P) => P.on).map((P) => P.i), northM: +(north * cable.rest).toFixed(1), dts, nanResets, cam: camera.position.toArray().map((v) => +v.toFixed(2)), t: +simT.toFixed(2), step: demo?.i, player: P(player.pos), speed: +player.speed.toFixed(2), held: cable.held, limit: cable.ended, wall: cable.limit.on, slack: +cable.slack.toFixed(2), slackOut: +(cable.slackOut ?? 99).toFixed(2), windingIn: cable.windingIn, windW: +cable.windW.toFixed(2), g: cable.g, tail: cable.tail, plugged: cable.plugged,
    out: +cable.outLen.toFixed(2), coil: +cable.coilLen.toFixed(2), end: P(e), stretch: +(cable.sim.stretch() * 100).toFixed(2), mission, pelvisY: +player.pelvisY.toFixed(3), resets: cable.resets || 0, boom: cable.lastBoom, peakV: +peakV.toFixed(1), peakVtime: +peakVt.toFixed(2), maxV: +cable.sim.speeds().max.toFixed(1) });
  document.body.appendChild(pre);
}
// ?perf[=x,y,z,tx,ty,tz]: how long a frame takes to draw, with each of the level's newer features switched off in turn
// (the fence's normal map / alpha to coverage / the fence itself, the panel's glow, the detailed props, shadows,
// the point lights). The camera is put at the view given (default: the start, looking through the fence). Times are
// ms per frame, synced with a pixel read-back; run in headless Chrome (software rendering, so fill rate shows).
if (params.has('perf')) (() => {
  frozen = true;
  const L = level.parts, gl = renderer.getContext(), px = new Uint8Array(4);
  const V = (params.get('perf') || '0.4,1.7,10.2,-0.6,1.1,0').split(',').map(Number);
  for (const id of ['hint', 'tut', 'prompt']) $(id)?.classList.remove('on');
  camera.position.set(V[0], V[1], V[2]); camera.lookAt(V[3], V[4], V[5]); camera.updateMatrixWorld();
  const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const time = () => { for (let i = 0; i < 3; i++) renderer.render(scene, camera); sync(); const N = +(params.get('perfN') || 12), t0 = performance.now(); for (let i = 0; i < N; i++) { renderer.render(scene, camera); sync(); } return +((performance.now() - t0) / N).toFixed(1); };
  const vis = (objs, v) => { for (const o of objs) if (o) o.visible = v; };
  const lights = () => [...L.lamps.map((l) => l.pl), L.glowLight, L.floodLight].filter(Boolean);
  const tests = {
    fenceNormalMap: [() => { L.fenceMat.normalMap = null; L.fenceMat.needsUpdate = true; }, (s) => { L.fenceMat.normalMap = s; L.fenceMat.needsUpdate = true; }, () => L.fenceMat.normalMap],
    fenceA2C: [() => { L.fenceMat.alphaToCoverage = false; L.fenceMat.needsUpdate = true; }, () => { L.fenceMat.alphaToCoverage = true; L.fenceMat.needsUpdate = true; }],
    fenceLinks: [() => vis(L.linkMeshes, false), () => vis(L.linkMeshes, true)],
    fenceShadow: [() => { for (const m of L.linkMeshes) m.castShadow = false; }, () => { for (const m of L.linkMeshes) m.castShadow = true; }],
    fencePhong: [() => { const f = L.fenceMat, pm = new THREE.MeshPhongMaterial({ map: f.map, normalMap: f.normalMap, shininess: 60, specular: 0x777777, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide }); for (const m of L.linkMeshes) m.material = pm; }, () => { for (const m of L.linkMeshes) m.material = L.fenceMat; }],
    fenceLambert: [() => { const f = L.fenceMat, lm = new THREE.MeshLambertMaterial({ map: f.map, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide }); for (const m of L.linkMeshes) m.material = lm; }, () => { for (const m of L.linkMeshes) m.material = L.fenceMat; }],
    panelGlow: [() => vis([...L.glow, L.glowLight], false), () => vis([...L.glow, L.glowLight], true)],
    character: [() => { charRoot.visible = false; }, () => { charRoot.visible = true; }],
    charPhysicalInstead: [() => { for (const [o, [p]] of charMats) o.material = p; }, () => { for (const [o, [, s]] of charMats) o.material = s; }],
    props: [() => vis([L.gen, L.panel], false), () => vis([L.gen, L.panel], true)],
    shadows: [() => { renderer.shadowMap.enabled = false; }, () => { renderer.shadowMap.enabled = true; }],
    pointLights: [() => vis(lights(), false), () => vis(lights(), true)],
  };
  const out = { size: [innerWidth, innerHeight, renderer.getPixelRatio()], lights: lights().length };
  out.base = time();
  renderer.info.reset(); renderer.info.autoReset = false; renderer.render(scene, camera); out.calls = renderer.info.render.calls; out.tris = renderer.info.render.triangles; renderer.info.autoReset = true;
  out.without = {};
  const only = params.get('perfOnly')?.split(','); // (?perfOnly=a,b: just those tests)
  for (const [k, [off, on, save]] of Object.entries(tests)) { if (only && !only.includes(k)) continue; const s = save?.(); off(); out.without[k] = time(); on(s); }
  out.baseAgain = time();
  const pre = document.createElement('pre'); pre.id = 'probe'; pre.style.display = 'none'; pre.textContent = JSON.stringify(out); document.body.appendChild(pre);
})();
window.dbg = { scene, camera, renderer, level, player, cable, input, cam, rig, mission, restart, step, CABLE, THROW, CAM };
