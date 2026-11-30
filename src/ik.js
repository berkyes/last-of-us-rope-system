// Rig access and analytic two-bone IK for the Mixamo skeleton.
//
// Everything is solved in world space. At load the character root is put at the origin with no rotation and the
// rest pose (T-pose) of every bone is recorded in that "model space": local quaternion / position (to reset), world
// quaternion / position (to know which way each bone points at rest). At run time the root carries the character's
// position and yaw, so "rest orientation now" = rootQ * restWorldQ.
//
// Bones are posed top-down: a bone's local quaternion is computed from the world orientation we want and its
// parent's CURRENT world orientation, so every parent must already be final when a child is set.
import * as THREE from 'three';

const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _m0 = new THREE.Matrix4(), _m1 = new THREE.Matrix4();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _n = new THREE.Vector3(), _mm = new THREE.Vector3(), _bn = new THREE.Vector3(), _cn = new THREE.Vector3();
const _u0 = new THREE.Vector3(), _f0 = new THREE.Vector3(), _u1 = new THREE.Vector3();
const _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3(), _e3 = new THREE.Vector3();

// Rotation that turns the frame (u0, f0) into the frame (u1, f1): u is the main axis (matched exactly), f only
// picks the roll around it (orthonormalised against u first). out = M1 * M0^T.
export function frameMap(u0, f0, u1, f1, out = new THREE.Quaternion()) {
  basis(u0, f0, _m0);
  basis(u1, f1, _m1);
  _m1.multiply(_m0.transpose());
  return out.setFromRotationMatrix(_m1);
}
function basis(u, f, m) {
  _e1.copy(u).normalize();
  _e2.copy(f).addScaledVector(_e1, -f.dot(_e1));
  if (_e2.lengthSq() < 1e-10) { // f parallel to u: any perpendicular will do
    _e2.set(_e1.y, -_e1.x, 0);
    if (_e2.lengthSq() < 1e-10) _e2.set(0, _e1.z, -_e1.y);
  }
  _e2.normalize();
  _e3.crossVectors(_e1, _e2);
  return m.makeBasis(_e1, _e2, _e3);
}

export class Rig {
  // root: the character's top Object3D (must be at the origin, unrotated, unscaled when this runs)
  constructor(root, bones) {
    this.root = root;
    this.b = {};
    for (const bone of bones) this.b[bone.name.replace(/^mixamorig:?/, '')] = bone;
    root.updateMatrixWorld(true);
    this.rest = new Map();
    for (const bone of bones) {
      this.rest.set(bone, {
        q: bone.quaternion.clone(), p: bone.position.clone(),
        wq: bone.getWorldQuaternion(new THREE.Quaternion()), wp: bone.getWorldPosition(new THREE.Vector3()),
      });
    }
    this.bones = bones;
    this.rootQ = new THREE.Quaternion();
  }

  get(name) {
    const b = this.b[name];
    if (!b) throw new Error('bone not found: ' + name);
    return b;
  }
  restPos(name) { return this.rest.get(this.get(name)).wp; }       // model space, metres
  restLen(a, b) { return this.restPos(a).distanceTo(this.restPos(b)); }

  // every bone back to the T-pose; the root keeps its transform
  reset() {
    for (const bone of this.bones) { const r = this.rest.get(bone); bone.quaternion.copy(r.q); bone.position.copy(r.p); }
    this.root.getWorldQuaternion(this.rootQ);
    this.root.updateMatrixWorld(true);
  }

  // rest orientation of a bone as carried by the root now
  restWorldQ(bone, out) { return out.copy(this.rootQ).multiply(this.rest.get(bone).wq); }
  // a model-space direction / point -> world, with the root as it is now
  dirToWorld(v, out) { return out.copy(v).applyQuaternion(this.rootQ); }

  setWorldQuat(bone, wq) {
    bone.parent.getWorldQuaternion(_q);
    bone.quaternion.copy(_q.invert()).multiply(wq);
    bone.updateMatrixWorld(true);
  }
  // apply an extra world-space rotation on top of the bone's current orientation
  rotateWorld(bone, dq) {
    bone.getWorldQuaternion(_q2);
    this.setWorldQuat(bone, _q2.premultiply(dq));
  }
  setWorldPos(bone, p) {
    bone.position.copy(bone.parent.worldToLocal(_a.copy(p)));
    bone.updateMatrixWorld(true);
  }
  // a rotation given in the character's own axes (model space) -> the same rotation in world space
  modelRotToWorld(qModel, out) { return out.copy(this.rootQ).multiply(qModel).multiply(_q.copy(this.rootQ).invert()); }

  // Two-bone IK: bones a (upper) -> b (middle) -> c (end, only its position is used).
  //  target: where c's origin should go (world). pole: a point the middle joint bends toward (world).
  //  bendRef: model-space direction the middle joint moves toward when the limb bends in the rest pose (knee: +Z,
  //    elbow: -Z); it fixes the twist of both bones so the hinge stays the anatomical one.
  //  maxReach: fraction of the full length the limb may straighten to (keeps a hint of bend, no snapping).
  // Returns how far c ended up from the target (0 when reachable).
  twoBone(a, b, c, target, pole, bendRef, maxReach = 0.999) {
    const ra = this.rest.get(a), rb = this.rest.get(b), rc = this.rest.get(c);
    const la = ra.wp.distanceTo(rb.wp), lb = rb.wp.distanceTo(rc.wp);
    a.getWorldPosition(_a);
    _n.subVectors(target, _a);
    const dist = _n.length();
    const d = THREE.MathUtils.clamp(dist, Math.abs(la - lb) + 1e-4, (la + lb) * maxReach);
    _n.multiplyScalar(1 / (dist || 1));
    // bend direction: the pole, made perpendicular to the a->target line
    _mm.subVectors(pole, _a);
    _mm.addScaledVector(_n, -_mm.dot(_n));
    if (_mm.lengthSq() < 1e-10) { this.dirToWorld(bendRef, _mm); _mm.addScaledVector(_n, -_mm.dot(_n)); }
    _mm.normalize();
    const cosA = THREE.MathUtils.clamp((la * la + d * d - lb * lb) / (2 * la * d), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
    _bn.copy(_a).addScaledVector(_n, la * cosA).addScaledVector(_mm, la * sinA); // new middle joint
    _cn.copy(_a).addScaledVector(_n, d);                                           // new end
    // upper bone: its rest direction a->b and rest bend side map to the new ones
    this.dirToWorld(_u0.subVectors(rb.wp, ra.wp), _u0);
    this.dirToWorld(bendRef, _f0);
    frameMap(_u0, _f0, _u1.subVectors(_bn, _a), _mm, _q2);
    this.setWorldQuat(a, _q2.multiply(this.restWorldQ(a, _q)));
    // lower bone, same idea from its own rest direction b->c
    this.dirToWorld(_u0.subVectors(rc.wp, rb.wp), _u0);
    frameMap(_u0, _f0, _u1.subVectors(_cn, _bn), _mm, _q2);
    this.setWorldQuat(b, _q2.multiply(this.restWorldQ(b, _q)));
    return Math.max(0, dist - d);
  }

  // Orient a bone so that two of its rest-pose directions (model space) point along two world directions
  // (u exactly, f as close as possible).
  orient(bone, u0Model, f0Model, u1World, f1World) {
    this.dirToWorld(u0Model, _u0);
    this.dirToWorld(f0Model, _f0);
    frameMap(_u0, _f0, u1World, f1World, _q2);
    this.setWorldQuat(bone, _q2.multiply(this.restWorldQ(bone, _q)));
  }
}
