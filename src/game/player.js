// The character: movement (a circle sliding along the level's boxes) and its pose.
//
// Body: the Mixamo locomotion clips (assets/anims.json), blended by speed and played at the speed the character
// really moves, so the feet do not slide:
//   idle <-> walk <-> run by speed; while aiming (the body faces the camera) walk / walk backwards / strafe left /
//   strafe right by the direction of travel; a little stepping on the spot while turning without moving.
// On top of the clips, in code (rig helpers from IK_Bones):
//   * cable arm: the right hand is solved onto the cable (carry, aim wind-up, throw swing, reach to the socket,
//     and wherever a taut cable has pulled it), blended in and out of the clip's arm
//   * winding: while cable is being wound into the coil the left hand goes hand over hand along the incoming
//     cable (reach out, grip, bring it to the coil hand, let go, reach again) and the coil hand circles with it
//   * end of the cable: the torso and head turn toward the cable, the body leans away and sinks a little
//   * picking up: the pelvis drops and the spine bends, the legs are re-solved so the feet stay where they were
//   * head turns toward where the camera looks; body banks into turns and leans with acceleration; fingers curl
import * as THREE from 'three';
import { smoothDampV, ease2 } from './smooth.js';

export const PL = {
  push: 4, brace: 1.2,                        // m/s2: how hard the legs can push against the end of the cable, and brace against its pull
  walk: 1.6, run: 4.2, aim: 1.5,              // m/s: walking is the default (the walk clip's own speed); Shift runs
                                              // (the run clip's own speed)
  accel: 10, decel: 14,                         // m/s^2: the body has mass, it does not start or stop at once
  stick: { accel0: 3, accel: 8, runAccel: 3.5 }, // ... with a touch stick it starts more gently: accel0 from rest,
                                              // building to accel at a walk, and runAccel above walking speed
                                              // (a thumb shoves the stick right out at once; a key is a decision)
  turn: 9,                                      // 1/s: how fast it turns to face where it is going
  radius: 0.3,
};
const Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1), BACK = new THREE.Vector3(0, 0, -1);
const deg = THREE.MathUtils.degToRad, clamp = THREE.MathUtils.clamp, lerp = THREE.MathUtils.lerp;
const _hc = new THREE.Vector3();
const sm = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));
const angDiff = (a, b) => { let d = (a - b) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; return d; };
const v3 = () => new THREE.Vector3();
const _p = v3(), _t = v3(), _u = v3(), _pole = v3(), _w = v3(), _s = v3(), _wr = v3(), _lt = v3(), _tg = v3(), _wt = v3(), _f = v3(), _g = v3(), _n = v3(), _ax = v3(), _pw = v3();
const _q = new THREE.Quaternion(), _qm = new THREE.Quaternion(), _qc = new THREE.Quaternion(), _qd = new THREE.Quaternion(), _e = new THREE.Euler();
const TAU = 2 * Math.PI;
// q (solved, in/out) blended toward `from` (the clip): k = 1 keeps q. The side the blend goes round is kept from
// frame to frame (sg), so two poses that are far apart never make it jump from one way round to the other.
function blendQ(q, from, k, sg, i) {
  const d = from.x * q.x + from.y * q.y + from.z * q.z + from.w * q.w;
  if (d * sg[i] < -0.15) sg[i] = -sg[i];
  const s = sg[i] * k, f = 1 - k;
  q.set(from.x * f + q.x * s, from.y * f + q.y * s, from.z * f + q.z * s, from.w * f + q.w * s).normalize();
}
// the throw's swing, 0..1..0 over its 0.62 s: a wind-up that eases in, at its peak when the coil is let go (0.25 s:
// the hand, which follows with a little lag, is then really up and forward), and a follow-through that eases out
export const THROW = { release: 0.25, end: 0.62 };
export const throwEnv = (t) => { const u = clamp(t / THROW.end, 0, 1); return sm(u / 0.36) * (1 - sm((u - 0.5) / 0.5)); };

export class Player {
  constructor(rig, level, anim) {
    this.rig = rig; this.level = level; this.anim = anim;
    const hips = rig.restPos('Hips');
    this.hipsY = hips.y;
    this.armLen = rig.restLen('LeftArm', 'LeftForeArm') + rig.restLen('LeftForeArm', 'LeftHand');
    this.shoulderOff = rig.restPos('RightArm').clone().sub(hips); // model space, from the pelvis
    // fingers: each joint's curl axis in the joint's own frame. Fingers curl about the grip axis (model Z: the
    // T-pose hands lie along X, palms down). The thumb first swings under the palm (about the fingers' axis, X) and
    // then closes over the fingers.
    this.fingers = { Left: [], Right: [] };
    for (const side of ['Left', 'Right']) for (const f of ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb']) for (const k of [1, 2, 3]) {
      const bone = rig.b[`${side}Hand${f}${k}`];
      if (!bone) continue;
      const inv = rig.rest.get(bone).wq.clone().invert();
      this.fingers[side].push({ bone, k, thumb: f === 'Thumb', pinky: f === 'Pinky' ? 1 : f === 'Ring' ? 0.5 : 0,
        axis: Z.clone().applyQuaternion(inv), axisX: new THREE.Vector3(1, 0, 0).applyQuaternion(inv), axisY: Y.clone().applyQuaternion(inv) });
    }
    // Hands. A fist holds the cable in a power grip: the cable lies across the palm (the grip axis), the fingers
    // wrap round it and the thumb closes over them. Per hand, in the T-pose (model space): f0 the way the fingers
    // point, pn the way the palm faces, u0 = f0 x pn the grip axis, and the grip centre in the hollow of the fist.
    this.arms = ['Left', 'Right'].map((n, i) => {
      const hand = rig.get(n + 'Hand'), wqInv = rig.rest.get(hand).wq.clone().invert();
      const f0 = rig.restPos(n + 'HandMiddle1').clone().sub(rig.restPos(n + 'Hand')).normalize(), pn = new THREE.Vector3(0, -1, 0);
      return {
        n, side: i ? -1 : 1, arm: rig.get(n + 'Arm'), fore: rig.get(n + 'ForeArm'), hand,
        w: 0, w1: 0, target: v3(), ts: v3(), tv: v3(), grip: 0, g1: 0, flip: 1, flipT: 0, sg: [1, 1], hq: new THREE.Quaternion(), live: false, q: [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()],
        f0, u0: f0.clone().cross(pn).normalize(),
        palmLocal: f0.clone().multiplyScalar(0.088).addScaledVector(pn, 0.036).applyQuaternion(wqInv), // in the hand bone's frame
        palm: v3(), shoulder: v3(),
      };
    });
    this.palmL = this.arms[0].palm; this.palmR = this.arms[1].palm; // where the fists' grip centres are (world, last pose)
    this.gripAxis = new THREE.Vector3(0, 0, 1);                      // the right fist's grip axis (world, last pose)
    this.legs = ['Left', 'Right'].map((n) => ({ up: rig.get(n + 'UpLeg'), leg: rig.get(n + 'Leg'), foot: rig.get(n + 'Foot'), ankle: v3(), knee: v3(), q: new THREE.Quaternion() }));
    this.pos = v3(); this.vel = v3(); this.fwd = v3(); this.left = v3();
    this.rootQ = new THREE.Quaternion();
    this.shoulder = v3();     // right shoulder (world), from the last pose
    this.throwT = -1;         // seconds into the throw swing (-1 = none)
    this.reachT = 0; this.reachTo = v3(); // > 0: the hand reaches to a point (plugging in, picking up)
    this.stoopTarget = 0;     // 0..1: bends down to the floor (picking the cable up)
    this.strain = 0;          // pulling against the end of the cable
    this.tugAcc = 0; this.tugSlow = 0; this.tug = 0; this.tugV = 0; // the cable's pull on the body (m/s2), and the upper body's answer
    this.wind = { w: 0, phase: 0, a: v3(), b: v3() }; // winding the cable in (from cable.js): see pose
    this.pull = { w: 0, yaw: 0, dir: null };           // taut cable: how hard, and the direction it runs off in
    this.place(level.spawn.x, level.spawn.z, level.spawn.yaw);
  }

  place(x, z, yaw) {
    this.pos.set(x, 0, z); this.vel.set(0, 0, 0); this.yaw = yaw; this.speed = 0;
    this.yawRate = 0; this.yawV = 0; this.fwdAcc = 0; this.phase = 0; this.idleT = 0; this.moveW = 0; this.runW = 0; this.shuffle = 0;
    this.dir = [1, 0, 0, 0]; // while aiming: how much of forward / back / left / right the travel is
    this.headYaw = 0; this.aimW = 0; this.lean = 0; this.roll = 0; this.stoop = 0; this.strainW = 0; this.pullTwist = 0;
    this.pelvisY = this.hipsY;
    for (const a of this.arms) { a.w = a.w1 = 0; a.grip = a.g1 = 0; a.live = false; }
    this.reachW = this.reach1 = 0; this.stoop1 = 0; this.posPrev = null;
    this.axes();
    this.shoulder.copy(this.pos).addScaledVector(this.left, this.shoulderOff.x).setY(this.hipsY + this.shoulderOff.y);
  }
  axes() {
    this.fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.left.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.rootQ.setFromAxisAngle(Y, this.yaw);
  }

  // dir: wanted direction on the ground (world, length 0..1). opts: sprint (run), run (0..1: part of the way from
  // walking to running, a touch stick), gentle (a touch stick: it starts more gently), aim, faceYaw (while aiming),
  // speed (a top speed given outright: the test autopilot),
  // drag (0..1, a taut cable slows you down), face (a yaw to turn to, whatever the travel)
  // limit: { on, n, p0 } the end of the cable as a wall (see cable.js): no travel along n past p0.
  // soft: { on, n, vmax, acc } before that: the speed along n is limited to vmax, and the taut cable pulls the body's
  //   mass back with the acceleration acc (through the arm: see cable.js). Against that the legs only add `push`
  //   (with the stick) + `brace` along n, so the body is held back, sways and is pulled back when you let go.
  move(dt, dir, { sprint = false, run = 0, gentle = false, walk = false, aim = false, faceYaw = 0, drag = 0, face = null, limit = null, soft = null, speed = null } = {}) {
    const m = Math.min(1, dir.length());
    const top = (speed ?? (aim ? PL.aim : lerp(PL.walk, PL.run, sprint ? 1 : clamp(run, 0, 1)))) * (1 - 0.62 * drag);
    _w.copy(dir).setY(0);
    if (m > 1e-3) _w.multiplyScalar((top * m) / _w.length()); else _w.set(0, 0, 0);
    if (soft && soft.on) {
      const a = _w.dot(soft.n); if (a > soft.vmax) _w.addScaledVector(soft.n, soft.vmax - a);
      const b = this.vel.dot(soft.n); if (b > soft.vmax) this.vel.addScaledVector(soft.n, soft.vmax - b);
    }
    const wall = limit && limit.on ? limit : null;
    if (wall) { // not a step further from the cable: neither wanted nor carried over from before
      const a = _w.dot(wall.n); if (a > 0) _w.addScaledVector(wall.n, -a);
      const b = this.vel.dot(wall.n); if (b > 0) this.vel.addScaledVector(wall.n, -b);
    }
    // approach the wanted velocity at a limited acceleration
    _u.subVectors(_w, this.vel);
    let up = PL.accel;
    if (gentle) { // (a touch stick: gently from rest, more once it is moving, gently again above walking speed)
      const G = PL.stick, sp0 = this.vel.length(), k0 = clamp(sp0 / (0.75 * PL.walk), 0, 1);
      up = sp0 >= PL.walk - 0.05 ? G.runAccel : G.accel0 + (G.accel - G.accel0) * k0 * k0 * (3 - 2 * k0);
    }
    const dv = _u.length(), lim = (_w.lengthSq() > this.vel.lengthSq() ? up : PL.decel) * dt;
    if (dv > lim) _u.multiplyScalar(lim / dv);
    if (soft && soft.on && soft.acc > 0) {
      const a = _u.dot(soft.n), max = (PL.push * clamp(dir.x * soft.n.x + dir.z * soft.n.z, 0, 1) + PL.brace) * dt;
      if (a > max) _u.addScaledVector(soft.n, max - a);
      _u.addScaledVector(soft.n, -soft.acc * dt);
    }
    const s0 = this.speed;
    this.vel.add(_u);
    _p.copy(this.pos);
    this.pos.addScaledVector(this.vel, dt);
    if (wall) { const e = (this.pos.x - wall.p0.x) * wall.n.x + (this.pos.z - wall.p0.z) * wall.n.z; if (e > 0) this.pos.addScaledVector(wall.n, -e); }
    if (this.level.resolveCircle(this.pos, PL.radius)) this.vel.subVectors(this.pos, _p).multiplyScalar(1 / dt); // slide along it
    this.shoulder.x += this.pos.x - _p.x; this.shoulder.z += this.pos.z - _p.z; // (the last pose's shoulder, carried along)
    this.speed = Math.hypot(this.vel.x, this.vel.z);
    this.fwdAcc = damp(this.fwdAcc, (this.speed - s0) / dt, 10, dt);
    // face the way it goes (or where the camera aims)
    const y0 = this.yaw;
    // (a critically damped turn: it starts and ends gently. Quickest while aiming, slowest for turning to what the
    // hands are busy with.)
    const tYaw = face != null ? face : aim ? faceYaw : this.speed > 0.25 ? Math.atan2(this.vel.x, this.vel.z) : null;
    if (tYaw != null) {
      const st = face != null ? 0.2 : aim ? 0.07 : 0.13, om = 2 / st, x = om * dt, e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
      const ch = angDiff(this.yaw, tYaw), tmp = (this.yawV + om * ch) * dt;
      this.yawV = (this.yawV - om * tmp) * e;
      this.yaw = this.yaw - ch + (ch + tmp) * e;
    } else { this.yawV *= Math.exp(-12 * dt); this.yaw += this.yawV * dt; }
    this.yawRate = damp(this.yawRate, angDiff(this.yaw, y0) / dt, 10, dt);
    this.aimW = damp(this.aimW, aim ? 1 : 0, 12, dt);
    this.axes();
  }

  // ---- which clips, where in their cycle (advanced by the distance really covered)
  gait(dt) {
    const C = this.anim.clips, v = this.speed;
    this.moveW = damp(this.moveW, sm(v / 0.55), 11, dt);
    this.runW = damp(this.runW, clamp((v - C.walk.speed) / (C.run.speed - C.walk.speed), 0, 1), 7, dt);
    // turning on the spot: step a little instead of swivelling on planted feet
    this.shuffle = damp(this.shuffle, v < 0.4 ? clamp(Math.abs(this.yawRate) / 4.5, 0, 0.5) : 0, 9, dt);
    if (v > 0.15) {
      const vf = this.vel.dot(this.fwd), vl = this.vel.dot(this.left), s = Math.abs(vf) + Math.abs(vl) + 1e-6;
      const want = [Math.max(0, vf) / s, Math.max(0, -vf) / s, Math.max(0, vl) / s, Math.max(0, -vl) / s];
      for (let i = 0; i < 4; i++) this.dir[i] = damp(this.dir[i], want[i], 10, dt);
    }
    const stride = lerp(C.walk.speed * C.walk.duration, C.run.speed * C.run.duration, this.runW * (1 - this.aimW)); // metres per cycle
    this.phase = (this.phase + (v / stride + this.shuffle * 1.3) * dt) % 1;
    this.idleT += dt;
    this.lean = damp(this.lean, clamp(this.fwdAcc * deg(0.9), deg(-8), deg(8)), 7, dt);
    this.roll = damp(this.roll, clamp(-this.yawRate * v * deg(1.3), deg(-9), deg(9)), 7, dt);
    ease2(this, 'stoop', 'stoop1', this.stoopTarget, 10, dt);
    ease2(this, 'reachW', 'reach1', this.reachT > 0 ? 1 : 0, 10, dt);
    this.strainW = damp(this.strainW, this.strain, 6, dt);
    // the yank of the cable's end on the upper body. It answers to the pull COMING ON (and going: a jerk) more
    // than to a steady pull, and as a mass on a spring: it is thrown toward the cable, swings back and settles.
    this.tugSlow = damp(this.tugSlow, this.tugAcc, 2.5, dt);
    { const want = clamp((this.tugAcc - this.tugSlow) / 8, -0.6, 1) + 0.3 * clamp(this.tugAcc / 12, 0, 1), w = 12, z = 0.4;
      this.tugV += (w * w * (want - this.tug) - 2 * z * w * this.tugV) * dt; this.tug += this.tugV * dt; }
  }

  // where the cable hand would like to be (world), before the cable pulls on it
  handWant(out) {
    const S = this.shoulder, right = _u.copy(this.left).negate(), W = this.wind;
    // carry: the coil hangs from the hand at the waist, swinging a little with the stride
    out.copy(S).addScaledVector(Y, -0.36).addScaledVector(this.fwd, 0.17 + 0.04 * Math.sin(TAU * this.phase) * this.moveW).addScaledVector(right, 0.1);
    if (W.w > 0.001) { // winding: held up in front, circling once per loop
      const a = TAU * W.phase;
      _p.copy(S).addScaledVector(Y, -0.27 + 0.03 * Math.sin(a)).addScaledVector(this.fwd, 0.27 + 0.02 * Math.cos(a)).addScaledVector(right, 0.06 + 0.015 * Math.cos(a));
      out.lerp(_p, W.w);
    }
    // cocked back beside the hip, ready for an underhand toss. (Not while the hands are still winding the cable in:
    // they stay in front doing that, and go back to the wind-up as the winding ends.)
    const aimK = this.aimW * (1 - W.w);
    if (aimK > 0.001) {
      _p.copy(S).addScaledVector(Y, -0.43).addScaledVector(this.fwd, -0.2).addScaledVector(right, 0.15);
      out.lerp(_p, aimK);
    }
    if (this.throwT >= 0) { // the swing: back -> forward and up
      _p.copy(S).addScaledVector(Y, 0.16).addScaledVector(this.fwd, 0.46).addScaledVector(right, 0.06);
      out.lerp(_p, throwEnv(this.throwT));
    }
    if (this.reachW > 0.001) { // reaching to the socket / down to the cable (eased in and out)
      _p.subVectors(this.reachTo, S);
      const l = _p.length(), r = this.armLen + 0.05;
      if (l > r) _p.multiplyScalar(r / l);
      out.lerp(_p.add(S), this.reachW);
    }
    return out;
  }

  // What an arm can do: a hand position is clamped, in place, to the shoulder's range. S: that shoulder,
  // side: +1 left, -1 right.
  //   reach 0.2 .. 0.44 m from the shoulder; at most 0.2 m behind the shoulder; not above shoulder height + 0.3;
  //   beside or behind the body it stays out to the side (never through the back);
  //   in front it may cross the body as far as the middle of the chest.
  clampArm(h, S, side) {
    _w.subVectors(h, S);
    let r = side * _w.dot(this.left), f = _w.dot(this.fwd), y = _w.y; // outward, forward, up
    for (let pass = 0; pass < 2; pass++) {
      f = Math.max(f, -0.2);
      y = Math.min(y, 0.3);
      r = Math.max(r, lerp(0.1 + 0.25 * clamp(-f / 0.2, 0, 1), -0.24, sm((f - 0.05) / 0.2))); // (a limit with no step in it)
      const l = Math.hypot(r, f, y) || 1e-6, k = clamp(l, 0.2, 0.44) / l; // (0.44: the fist can be there whichever way the wrist is turned)
      r *= k; f *= k; y *= k;
    }
    return h.copy(S).addScaledVector(this.left, side * r).addScaledVector(this.fwd, f).addScaledVector(Y, y);
  }
  clampHand(h) { return this.clampArm(h, this.shoulder, -1); }

  // pose the skeleton. hand: world position of the right hand's grip (cable in hand), or null
  pose(dt, hand, lookYaw) {
    const rig = this.rig, R = rig.root, B = (n) => rig.get(n), an = this.anim, C = an.clips;
    R.position.set(this.pos.x, 0, this.pos.z);
    R.quaternion.copy(this.rootQ);
    rig.reset();

    // ---- 1. the clips
    const m = Math.max(this.moveW, this.shuffle), a = this.aimW, D = this.dir;
    const ph = (c) => this.phase + C[c].phase - C.walk.phase; // (the clips do not all start at the same point of the cycle)
    an.begin();
    an.add('idle', this.idleT / C.idle.duration, 1 - m);
    an.add('walk', ph('walk'), m * (1 - a) * (1 - this.runW));
    an.add('run', ph('run'), m * (1 - a) * this.runW);
    if (a > 0.01) {
      an.add('walk', ph('walk'), m * a * D[0]);
      an.add('walk', -ph('walk'), m * a * D[1]);       // backwards: the walk played in reverse
      an.add('strafeL', ph('strafeL'), m * a * D[2]);
      an.add('strafeR', ph('strafeR'), m * a * D[3]);
    }
    if (an.w < 1e-3) an.add('idle', 0, 1);
    an.apply();
    const hipsB = B('Hips');
    _p.copy(this.pos).addScaledVector(this.left, an.hips.x).addScaledVector(this.fwd, an.hips.z);
    _p.y = an.hips.y;
    rig.setWorldPos(hipsB, _p);
    rig.setWorldQuat(hipsB, _q.copy(this.rootQ).multiply(an.hipsQ));

    // ---- 2. pelvis down (picking up, straining): the legs are solved again onto where the clip put the feet
    // (how far down it has to go. To the floor: a HALF squat, and the rest by bending forward from the hips, the
    // way you pick something up, not a full squat down onto the heels. The pelvis tips forward with the trunk.)
    const deep = clamp((0.55 - this.reachTo.y) / 0.5, 0, 1);
    const drop = (0.3 + 0.12 * deep) * this.stoop + 0.07 * this.strainW, hinge = deg(24) * deep * this.stoop;
    if (drop > 0.003) {
      for (const L of this.legs) { L.foot.getWorldPosition(L.ankle); L.leg.getWorldPosition(L.knee); L.foot.getWorldQuaternion(L.q); }
      _p.y -= drop;
      _p.addScaledVector(this.fwd, -0.13 * this.stoop);
      rig.setWorldPos(hipsB, _p);
      if (hinge > 0.001) { _qm.setFromEuler(_e.set(hinge, 0, 0, 'YXZ')); rig.modelRotToWorld(_qm, _q); rig.rotateWorld(hipsB, _q); }
      for (const L of this.legs) {
        _pole.copy(L.knee).addScaledVector(this.fwd, 0.4);
        rig.twoBone(L.up, L.leg, L.foot, L.ankle, _pole, Z, 0.995);
        rig.setWorldQuat(L.foot, L.q);
      }
    }
    this.pelvisY = _p.y;

    // ---- 3. spine: lean (acceleration, stooping, straining), bank, the aim / throw twist, the turn to a taut cable
    const P = this.pull;
    this.pullTwist = damp(this.pullTwist, P.w > 0.05 ? clamp(angDiff(P.yaw, this.yaw), -1.1, 1.1) * 0.55 * P.w : 0, 7, dt);
    // (the yank: the chest goes toward the cable, the way it pulls, and the holding shoulder is drawn round to it)
    const tgF = P.dir ? P.dir.x * this.fwd.x + P.dir.z * this.fwd.z : 0, tgL = P.dir ? P.dir.x * this.left.x + P.dir.z * this.left.z : 0;
    const lean = this.lean + deg(44 + 18 * deep) * this.stoop + deg(12) * this.strainW + deg(16) * this.tug * tgF;
    const tugRoll = -deg(11) * this.tug * tgL, tugTwist = P.dir ? clamp(angDiff(P.yaw, this.yaw), -1.1, 1.1) * 0.22 * this.tug : 0;
    // (the aim's twist of the shoulders waits for the winding to end, as the arm's wind-up does: twisted, the left
    // hand cannot reach the coil hand to take the cable)
    const twist = -deg(28) * this.aimW * (1 - this.wind.w) + (this.throwT >= 0 ? deg(42) * throwEnv(this.throwT) : 0) + this.pullTwist
      + deg(3.5) * Math.sin(TAU * this.wind.phase) * this.wind.w // (the shoulders go round a little with the winding)
      + tugTwist;
    _qm.setFromEuler(_e.set(lean / 3, twist / 3, (this.roll + tugRoll) / 3, 'YXZ'));
    rig.modelRotToWorld(_qm, _q);
    for (const n of ['Spine', 'Spine1', 'Spine2']) rig.rotateWorld(B(n), _q);
    // head: toward where the camera looks (toward the cable when it has run out), level when the body bends
    const look = P.w > 0.5 ? angDiff(P.yaw, this.yaw) * 0.6 : angDiff(lookYaw ?? this.yaw, this.yaw);
    this.headYaw = damp(this.headYaw, clamp(look, deg(-60), deg(60)), 6, dt);
    _qm.setFromEuler(_e.set(-lean * 0.35, (this.headYaw - twist) / 2, 0, 'YXZ'));
    rig.modelRotToWorld(_qm, _q);
    rig.rotateWorld(B('Neck'), _q);
    rig.rotateWorld(B('Head'), _q);

    // ---- 4. arms: the clip's swing, with the cable hand (right) and the winding hand (left) solved on top.
    // Everything eases: the weights (two stages), the targets (springs, in the body's frame) and the wrists.
    const W = this.wind, [AL, AR] = this.arms;
    const hadPrev = !!this.posPrev, pp = this.posPrev || (this.posPrev = v3());
    let dyaw = hadPrev ? this.yaw - this.yawPrev : 0; dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    const ridX = pp.x, ridZ = pp.z, ridC = Math.cos(dyaw), ridS = Math.sin(dyaw);
    pp.copy(this.pos); this.yawPrev = this.yaw;
    AR.arm.getWorldPosition(this.shoulder);
    AL.arm.getWorldPosition(AL.shoulder);
    // right: on the cable (its place is already smooth: cable.hand). Its grip axis is the way the coil's loops run
    // through the fist (forward), turning toward a taut cable.
    if (hand) AR.target.copy(hand);
    ease2(AR, 'w', 'w1', hand ? 1 : 0, 13, dt);
    ease2(AR, 'grip', 'g1', hand ? 1 : 0, 12, dt);
    _ax.copy(this.fwd);
    if (P.w > 0.05 && P.dir) _ax.lerp(P.dir, Math.min(1, P.w)).normalize();
    _pw.copy(this.left).multiplyScalar(0.8).addScaledVector(Y, -0.3);          // the palm faces in, toward the body
    // (elbow poles: well behind the shoulder, a little out and down. A hand can never be in that direction, see
    // clampArm, so the elbow's side never flips.)
    _pole.copy(this.shoulder).addScaledVector(Y, -0.15).addScaledVector(this.fwd, -0.7).addScaledVector(this.left, -0.25);
    this.solveArm(AR, _pole, _ax, _pw, dt);
    this.gripAxis.copy(AR.axis || this.fwd);
    // left: hand over hand along the incoming cable. u 0..0.55: gripping, it brings the cable from the reach point
    // to the coil hand; 0.55..1: open, back out along the cable in a low arc. The path is kept inside what the arm
    // can do, then followed by a spring: the cable it reaches for is a simulated thing and does not hold still.
    const gs = W.split ?? 0.55, u = ((W.phase % 1) + 1) % 1, gather = u < gs;
    // (When it bends down and the hand has nothing else to do, it goes onto the left knee: the arm folds at the
    // elbow, as it does when you crouch, instead of hanging straight from a tilted shoulder.)
    const winding = W.w > 0.01, brace = winding ? 0 : this.stoop;
    if (winding) {
      _t.copy(W.b).addScaledVector(Y, 0.02).addScaledVector(this.left, 0.13).addScaledVector(this.fwd, 0.03); // beside the coil hand, a little out
      _w.subVectors(W.a, AL.shoulder);                                           // the reach point, within the arm's reach
      const l = _w.length(), r = this.armLen * 0.86;
      if (l > r) _w.multiplyScalar(r / l);
      _w.add(AL.shoulder);
      // A round path, at a steady rate, never stopping: out along the lower side (the pull), back over the top and
      // down onto the coil hand (laying the loop on it). th: 0 at the coil hand, pi at the far point.
      const th = gather ? Math.PI * (1 + u / gs) : (Math.PI * (u - gs)) / (1 - gs), wsn = Math.sin(th);
      _lt.addVectors(_t, _w).multiplyScalar(0.5).addScaledVector(_p.subVectors(_w, _t), -0.5 * Math.cos(th))
        .addScaledVector(Y, -0.13 * wsn).addScaledVector(this.fwd, 0.05 * Math.abs(wsn));
      // (a wide turn, out in front: the palm is never nearer than 0.26 m to the body's own line. Before, the low
      // side of the turn came back toward the waist. Not further out than that: the coil hand itself is only 0.2 m
      // out, and the left hand has to come within a hand's width of it to take the cable.)
      { const f = (_lt.x - this.pos.x) * this.fwd.x + (_lt.z - this.pos.z) * this.fwd.z; if (f < 0.26) _lt.addScaledVector(this.fwd, 0.26 - f); }
    } else if (brace > 0.01) {
      this.legs[0].leg.getWorldPosition(_lt);                                    // the left knee
      _lt.addScaledVector(Y, 0.075).addScaledVector(this.fwd, 0.02).addScaledVector(this.left, 0.01);
    }
    if (winding || brace > 0.01) {
      this.clampArm(_lt, AL.shoulder, 1);
      if (hadPrev) { // (its place rides and turns with the body)
        const x = AL.ts.x - ridX, z = AL.ts.z - ridZ, vx = AL.tv.x * ridC + AL.tv.z * ridS;
        AL.ts.x = this.pos.x + x * ridC + z * ridS; AL.ts.z = this.pos.z - x * ridS + z * ridC;
        AL.tv.z = -AL.tv.x * ridS + AL.tv.z * ridC; AL.tv.x = vx;
      }
      if (AL.w < 0.01) { AL.ts.copy(AL.palm); AL.tv.set(0, 0, 0); } // it sets out from where the clip has the hand
      smoothDampV(AL.ts, _lt, AL.tv, 0.06, 5, dt);
      // While winding, the hand keeps out of a round space about the trunk (0.27 m from the pelvis' own upright
      // line): on its way from hanging at the side to the cable in front it goes ROUND the hip, not through it.
      if (winding) {
        hipsB.getWorldPosition(_hc);
        const dx = AL.ts.x - _hc.x, dz = AL.ts.z - _hc.z, d = Math.hypot(dx, dz), R = 0.27 * Math.min(1, W.w * 2);
        if (d < R && d > 1e-4) {
          const k = R / d - 1; AL.ts.x += dx * k; AL.ts.z += dz * k;
          const vn = (AL.tv.x * dx + AL.tv.z * dz) / d; if (vn < 0) { AL.tv.x -= (dx / d) * vn; AL.tv.z -= (dz / d) * vn; } // (no speed inward)
        }
      }
      AL.target.copy(AL.ts);
    }
    ease2(AL, 'w', 'w1', winding ? W.w : brace > 0.01 ? sm(brace * 1.4) : 0, 12, dt);
    ease2(AL, 'grip', 'g1', W.w > 0.3 ? (gather ? 1 : 0.5) : brace * 0.2, 14, dt);
    if (winding) {
      _ax.subVectors(W.a, AL.target); if (_ax.lengthSq() < 1e-6) _ax.copy(this.fwd); _ax.normalize(); // along the cable it holds
      _pw.copy(this.left).multiplyScalar(-0.6).addScaledVector(Y, -0.6);
    } else { _ax.copy(this.left); _pw.set(0, -1, 0); } // on the knee: the palm down, the hand across it
    // (the elbow: out to the side while winding, so the forearm comes to the cable from beside the body. Pointing
    // back, as it does for the hand on the knee, it hung straight down from the shoulder with the hand in front of
    // the belly: the elbow was INSIDE the trunk and the forearm came out of the stomach.)
    if (winding) _pole.copy(AL.shoulder).addScaledVector(Y, -0.3).addScaledVector(this.fwd, -0.2).addScaledVector(this.left, 0.6);
    else _pole.copy(AL.shoulder).addScaledVector(Y, -0.15).addScaledVector(this.fwd, -0.7).addScaledVector(this.left, 0.25);
    this.solveArm(AL, _pole, _ax, _pw, dt);

    // ---- 5. fingers: relaxed, or closed round the cable (power grip)
    for (const A of this.arms) {
      const g = A.grip, sgn = -A.side;
      for (const f of this.fingers[A.n]) {
        const q = f.bone.quaternion.copy(rig.rest.get(f.bone).q);
        if (f.thumb) {
          if (f.k === 1) q.multiply(_qm.setFromAxisAngle(f.axisX, sgn * (0.25 + 0.75 * g))).multiply(_qm.setFromAxisAngle(f.axisY, -sgn * (0.1 + 0.45 * g)));
          else q.multiply(_qm.setFromAxisAngle(f.axisY, -sgn * (0.15 + (f.k === 2 ? 0.55 : 0.75) * g)));
        } else {
          const relaxed = [0.2, 0.32, 0.22][f.k - 1] + 0.06 * f.pinky, closed = [1.12, 1.5, 0.95][f.k - 1] + 0.1 * f.pinky;
          q.multiply(_qm.setFromAxisAngle(f.axis, sgn * (relaxed + (closed - relaxed) * g)));
        }
      }
    }
    hipsB.updateMatrixWorld(true);
    for (const A of this.arms) { A.hand.getWorldPosition(_t); A.hand.getWorldQuaternion(_q); A.palm.copy(A.palmLocal).applyQuaternion(_q).add(_t); }
  }

  // An arm onto a grip: the hollow of the fist (not the wrist) goes to the target, with the hand turned so the
  // cable lies across the palm: `axis` is the cable's direction there, kept mostly square to the forearm (a wrist
  // cannot hold a cable along the arm); `palmWant` picks which of the two ways round the hand goes.
  // No iteration, so nothing can fail to settle: the hand's orientation is decided first, the wrist is then put
  // exactly where that orientation needs it, and the arm is solved onto the wrist. Everything is continuous:
  //  * coming in and going out (A.w), the fist travels between where the clip has it and the target, and the
  //    elbow's swivel is blended with the clip's arm
  //  * the hand's orientation (kept in the body's frame) turns at a limited rate, at most 570 deg/s, starting from
  //    the clip's; which way round it goes only changes if the other way has been better for 0.3 s
  //  * the elbow never snaps straight: the reach is compressed softly toward full stretch (softReach)
  solveArm(A, pole, axis, palmWant, dt) {
    const rig = this.rig, { arm, fore, hand } = A;
    if (A.w < 0.004) {
      // gone out: the arm is the clip's again. If the wrist has not quite turned back yet, it finishes that turn
      // (at the same limited rate) instead of snapping the last bit.
      if (!A.live) return;
      hand.getWorldQuaternion(_q);
      _qc.copy(this.rootQ).invert().multiply(_q);
      const ang = A.hq.angleTo(_qc);
      if (ang < 0.03) { A.live = false; return; }
      A.hq.slerp(_qc, Math.min(1 - Math.exp(-14 * dt), (10 * dt) / ang, 1));
      rig.setWorldQuat(hand, _q.copy(this.rootQ).multiply(A.hq));
      return;
    }
    A.q[0].copy(arm.quaternion); A.q[1].copy(fore.quaternion);
    hand.getWorldPosition(_t); hand.getWorldQuaternion(_q);
    _qc.copy(this.rootQ).invert().multiply(_q);                                   // the clip's hand, in the body's frame
    _tg.copy(A.palmLocal).applyQuaternion(_q).add(_t).lerp(A.target, sm(A.w));    // from the clip's fist to the target
    arm.getWorldPosition(_s);
    // a first solve, only to see which way the forearm will point
    rig.twoBone(arm, fore, hand, this.softReach(_wr.copy(_tg), _s), pole, BACK, 0.995);
    fore.getWorldPosition(_u); hand.getWorldPosition(_t);
    _f.subVectors(_t, _u).normalize();                       // forearm: about where the fingers point
    _g.copy(axis).addScaledVector(_f, -0.85 * axis.dot(_f));
    if (_g.lengthSq() < 1e-4) _g.crossVectors(_f, Y);
    _g.normalize();
    // palm normal for this axis = axis x fingers: the other way round if that faces away from where the palm should
    if (_n.crossVectors(_g, _f).dot(palmWant) * A.flip < -0.3) { A.flipT += dt; if (A.flipT > 0.3 || !A.live) { A.flip = -A.flip; A.flipT = 0; } } else A.flipT = 0;
    if (A.flip < 0) _g.negate();
    (A.axis || (A.axis = v3())).copy(_g);
    rig.orient(hand, A.u0, A.f0, _g, _f);
    hand.getWorldQuaternion(_q);
    _qd.copy(this.rootQ).invert().multiply(_q);              // the orientation wanted, in the body's frame
    if (A.w1 < A.w - 0.002) _qd.copy(_qc);                   // (on the way out: back to the clip's)
    const fresh = !A.live;
    if (fresh) { A.hq.copy(_qc); A.live = true; }
    const ang = A.hq.angleTo(_qd);
    if (ang > 1e-5) A.hq.slerp(_qd, Math.min(1 - Math.exp(-14 * dt), (10 * dt) / ang, 1));
    // the wrist, exactly where this orientation puts the fist on the target
    _q.copy(this.rootQ).multiply(A.hq);
    _wr.copy(A.palmLocal).applyQuaternion(_q);
    rig.twoBone(arm, fore, hand, this.softReach(_wr.subVectors(_tg, _wr), _s), pole, BACK, 0.995);
    if (fresh) { A.sg[0] = A.q[0].dot(arm.quaternion) < 0 ? -1 : 1; A.sg[1] = A.q[1].dot(fore.quaternion) < 0 ? -1 : 1; }
    const k = sm(Math.min(1, A.w * 2));
    if (k < 0.999) { blendQ(arm.quaternion, A.q[0], k, A.sg, 0); blendQ(fore.quaternion, A.q[1], k, A.sg, 1); }
    arm.updateMatrixWorld(true);
    rig.setWorldQuat(hand, _q);
  }
  // a wrist position, brought inside the arm's reach softly: past 86 % of the arm's length it approaches 98.5 %
  // without ever getting there, so the elbow straightens gradually instead of locking
  softReach(wrist, shoulder) {
    _w.subVectors(wrist, shoulder);
    const l = _w.length(), L = this.armLen;
    if (l > 0.86 * L) wrist.copy(shoulder).addScaledVector(_w, (L * (0.86 + 0.125 * (1 - Math.exp(-(l / L - 0.86) / 0.125)))) / l);
    return wrist;
  }
}
