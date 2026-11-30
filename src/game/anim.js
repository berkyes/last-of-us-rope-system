// Clip sampler / blender for the baked Mixamo clips (assets/anims.json, made by tools/make-anims.mjs).
// No AnimationMixer: each frame the game says which clips, where in their cycle and how much of each, and the blend
// is written straight onto the rig's bones (local quaternions; the hips come back in model space so the game can
// place them). Everything procedural (cable arm, winding hand, stoop, look) is then layered on top by player.js.
import * as THREE from 'three';

const _q = new THREE.Quaternion();

export class Anim {
  constructor(data, rig) {
    this.fps = data.fps;
    this.bones = data.bones.map((n) => rig.get(n));
    this.nb = this.bones.length;
    this.clips = {};
    const bytes = (b64) => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; };
    for (const [name, c] of Object.entries(data.clips)) this.clips[name] = { ...c, q: new Int16Array(bytes(c.q)), hips: new Float32Array(bytes(c.hips)) };
    this.acc = new Float32Array(this.nb * 4);
    this.hips = new THREE.Vector3();   // blended hips position, model space (m)
    this.hipsQ = new THREE.Quaternion(); // blended hips orientation, model space
    this.w = 0;
  }
  begin() { this.acc.fill(0); this.hips.set(0, 0, 0); this.w = 0; }
  // add a clip at u (0..1 through the clip; loops wrap, one-shots clamp) with weight w
  add(name, u, w) {
    if (w < 1e-4) return;
    const c = this.clips[name], nb = this.nb, acc = this.acc;
    let x = c.loop ? (((u % 1) + 1) % 1) * c.frames : Math.min(Math.max(u, 0), 1) * (c.frames - 1);
    const i0 = Math.min(c.frames - 1, Math.floor(x)), i1 = c.loop ? (i0 + 1) % c.frames : Math.min(c.frames - 1, i0 + 1), t = x - i0;
    const a = i0 * nb * 4, b = i1 * nb * 4, q = c.q;
    for (let k = 0; k < nb * 4; k += 4) {
      let x0 = q[a + k], y0 = q[a + k + 1], z0 = q[a + k + 2], w0 = q[a + k + 3];
      let x1 = q[b + k], y1 = q[b + k + 1], z1 = q[b + k + 2], w1 = q[b + k + 3];
      if (x0 * x1 + y0 * y1 + z0 * z1 + w0 * w1 < 0) { x1 = -x1; y1 = -y1; z1 = -z1; w1 = -w1; }
      x0 += (x1 - x0) * t; y0 += (y1 - y0) * t; z0 += (z1 - z0) * t; w0 += (w1 - w0) * t;
      // same hemisphere as what is already accumulated, then a weighted sum (normalised in apply)
      const s = (acc[k] * x0 + acc[k + 1] * y0 + acc[k + 2] * z0 + acc[k + 3] * w0 < 0 ? -w : w) / 32767;
      acc[k] += x0 * s; acc[k + 1] += y0 * s; acc[k + 2] += z0 * s; acc[k + 3] += w0 * s;
    }
    const h = c.hips;
    this.hips.x += (h[i0 * 3] + (h[i1 * 3] - h[i0 * 3]) * t) * w;
    this.hips.y += (h[i0 * 3 + 1] + (h[i1 * 3 + 1] - h[i0 * 3 + 1]) * t) * w;
    this.hips.z += (h[i0 * 3 + 2] + (h[i1 * 3 + 2] - h[i0 * 3 + 2]) * t) * w;
    this.w += w;
  }
  // write the blend onto the bones (all but the hips, which the caller places: see this.hips / this.hipsQ)
  apply() {
    const acc = this.acc;
    this.hips.multiplyScalar(1 / (this.w || 1));
    this.hipsQ.set(acc[0], acc[1], acc[2], acc[3]).normalize();
    for (let i = 1; i < this.nb; i++) {
      const k = i * 4;
      this.bones[i].quaternion.copy(_q.set(acc[k], acc[k + 1], acc[k + 2], acc[k + 3]).normalize());
    }
  }
}
