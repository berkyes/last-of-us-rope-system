// Bake the Mixamo locomotion clips (FBX, "without skin") into assets/anims.json for the cable puzzle.
// usage: node tools/make-anims.mjs ["<folder with the .fbx files>"]     (default: C:/Users/berk/Desktop/Locomotion Pack)
//
// Per clip, resampled at 30 fps:
//   q     local quaternion of every body bone (fingers left out: they are posed in code), int16
//   hips  hips position in metres, model space (X = the character's left, Y up, Z forward), with the root motion
//         (the straight-line travel) taken out, so the clip plays in place and the game moves the character
//   speed the root motion's speed (m/s): the game plays the clip at its own speed / this, so feet do not slide
//   phase where in the cycle the clip starts, from the feet's height difference (first harmonic), so walk, run and
//         the strafes can be blended with their steps in time
// The clips fit the game's character.glb directly: same Mixamo rig, same bone frames (checked below by posing the
// GLB's skeleton with a frame and comparing joint positions with the FBX's own).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = path.join(root, 'node_modules'); // (three, from this project's package.json: `npm install`)
if (!fs.existsSync(path.join(nm, 'three'))) throw new Error('three not found: run `npm install` in the project folder');
const THREE = await import(pathToFileURL(path.join(nm, 'three/build/three.module.js')));
const { FBXLoader } = await import(pathToFileURL(path.join(nm, 'three/examples/jsm/loaders/FBXLoader.js')));
const dir = process.argv[2] || 'C:/Users/berk/Desktop/Locomotion Pack';
const FPS = 30;
const CLIPS = { // file -> name in the game, looping?
  'idle.fbx': ['idle', true], 'walking.fbx': ['walk', true], 'running.fbx': ['run', true],
  'left strafe walking.fbx': ['strafeL', true], 'right strafe walking.fbx': ['strafeR', true],
  'left strafe.fbx': ['strafeRunL', true], 'right strafe.fbx': ['strafeRunR', true],
};
const BONES = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
  'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase', 'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase'];
const strip = (n) => n.replace(/^mixamorig:?/, '');
const quiet = console.warn; console.warn = () => {};

// the game's skeleton (rest pose) from character.glb, for the fit check
const glb = fs.readFileSync(path.join(root, 'assets/character.glb'));
const gj = JSON.parse(glb.slice(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
function glbSkeleton() {
  const objs = gj.nodes.map((n) => {
    const o = new THREE.Object3D();
    o.name = strip(n.name || '');
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    if (n.scale) o.scale.fromArray(n.scale);
    return o;
  });
  gj.nodes.forEach((n, i) => (n.children || []).forEach((c) => objs[i].add(objs[c])));
  const top = new THREE.Group();
  objs.filter((o) => !o.parent).forEach((o) => top.add(o));
  return { top, by: Object.fromEntries(objs.map((o) => [o.name, o])) };
}

const out = { fps: FPS, bones: BONES, clips: {} };
const b64 = (ta) => Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength).toString('base64');
let worst = 0;
for (const [file, [name, loop]] of Object.entries(CLIPS)) {
  const buf = fs.readFileSync(path.join(dir, file));
  const o = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  const clip = o.animations[0], dur = clip.duration;
  const by = {};
  o.traverse((x) => { if (x.isBone) by[strip(x.name).replace(/^mixamorig/, '')] = x; });
  const mixer = new THREE.AnimationMixer(o);
  mixer.clipAction(clip).play();
  const N = Math.max(2, Math.round(dur * FPS)), frames = loop ? N : N + 1; // a loop's last frame would repeat its first
  const q = new Int16Array(frames * BONES.length * 4), hips = new Float32Array(frames * 3), footH = [];
  const wp = new THREE.Vector3(), wl = new THREE.Vector3(), wr = new THREE.Vector3();
  for (let f = 0; f < frames; f++) {
    mixer.setTime((f / N) * dur);
    o.updateMatrixWorld(true);
    BONES.forEach((bn, bi) => { const bq = by[bn].quaternion.toArray(); for (let c = 0; c < 4; c++) q[(f * BONES.length + bi) * 4 + c] = Math.round(bq[c] * 32767); });
    by.Hips.getWorldPosition(wp);
    hips.set([wp.x * 0.01, wp.y * 0.01, wp.z * 0.01], f * 3);
    by.LeftFoot.getWorldPosition(wl); by.RightFoot.getWorldPosition(wr);
    footH.push((wl.y - wr.y) * 0.01);
    if (name === 'walk' && f === 9) { // fit check: the same frame on the GLB's skeleton
      const G = glbSkeleton();
      G.top.updateMatrixWorld(true);
      const pq = G.by.Hips.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
      G.by.Hips.quaternion.copy(pq).multiply(by.Hips.getWorldQuaternion(new THREE.Quaternion()));
      G.by.Hips.position.copy(G.by.Hips.parent.worldToLocal(wp.clone().multiplyScalar(0.01)));
      for (const bn of BONES.slice(1)) G.by[bn].quaternion.copy(by[bn].quaternion);
      G.top.updateMatrixWorld(true);
      for (const bn of ['Head', 'LeftHand', 'RightHand', 'LeftFoot', 'RightFoot', 'LeftToeBase']) {
        const a = G.by[bn].getWorldPosition(new THREE.Vector3()), b = by[bn].getWorldPosition(new THREE.Vector3()).multiplyScalar(0.01);
        worst = Math.max(worst, a.distanceTo(b));
      }
    }
  }
  // root motion: straight-line travel over the clip (loops only), removed; what is left is centred
  let speed = 0, dirv = [0, 0];
  if (loop) {
    mixer.setTime(dur - 1e-4); o.updateMatrixWorld(true); by.Hips.getWorldPosition(wp);
    const dx = wp.x * 0.01 - hips[0], dz = wp.z * 0.01 - hips[2];
    speed = Math.hypot(dx, dz) / dur;
    if (speed < 0.2) speed = 0; else dirv = [dx / (speed * dur), dz / (speed * dur)];
    let mx = 0, mz = 0;
    for (let f = 0; f < frames; f++) { hips[f * 3] -= speed ? dx * (f / N) : 0; hips[f * 3 + 2] -= speed ? dz * (f / N) : 0; mx += hips[f * 3]; mz += hips[f * 3 + 2]; }
    for (let f = 0; f < frames; f++) { hips[f * 3] -= mx / frames; hips[f * 3 + 2] -= mz / frames; }
  } else { const x0 = hips[0], z0 = hips[2]; for (let f = 0; f < frames; f++) { hips[f * 3] -= x0; hips[f * 3 + 2] -= z0; } }
  // cycle phase from the feet's height difference (first harmonic): 0 = the left foot is at its highest
  let re = 0, im = 0;
  for (let f = 0; f < frames; f++) { const a = (2 * Math.PI * f) / frames; re += footH[f] * Math.cos(a); im += footH[f] * Math.sin(a); }
  const phase = speed ? ((Math.atan2(im, re) / (2 * Math.PI)) % 1 + 1) % 1 : 0;
  out.clips[name] = { frames, duration: +dur.toFixed(4), loop, speed: +speed.toFixed(3), dir: dirv.map((v) => +v.toFixed(3)), phase: +phase.toFixed(4), q: b64(q), hips: b64(hips) };
  console.log(name.padEnd(11), `${frames} frames  ${dur.toFixed(2)} s  speed ${speed.toFixed(2)} m/s  dir (${dirv.map((v) => v.toFixed(2))})  phase ${phase.toFixed(2)}  hipsY ${hips[1].toFixed(3)}`);
}
console.warn = quiet;
console.log(`fit check (walk frame 9, GLB skeleton vs FBX): worst joint error ${(worst * 1000).toFixed(2)} mm`);
if (worst > 0.005) { console.error('the clips do NOT fit this rig'); process.exit(1); }
const file = path.join(root, 'assets/anims.json');
fs.writeFileSync(file, JSON.stringify(out));
console.log(`wrote ${file} (${(fs.statSync(file).size / 1024).toFixed(0)} kB)`);
