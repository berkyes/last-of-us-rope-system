// The cable: a RopeSim rope fixed to the generator, plus everything about carrying it.
//
//  * On the ground it is a free rope (particle 0 pinned to the generator outlet, a heavy plug on the last one).
//  * Picked up at particle g: the hand holds g. The rest of the cable (toward the plug) is REELED IN: particle
//    `tail` is drawn to the hands and, as each one arrives, the next one is gripped.
//  * The COIL is the cable itself: the particles between g and tail stay in the simulation, and once per loop a
//    pair of them is pinned in the fist (PASS pins, one cable's width apart along the grip axis, so the cable runs
//    straight through the hand). The loops between the pins hang, swing, bump into the body and the level like any
//    other part of the cable. Nothing is drawn that is not simulated.
//  * Walking away pulls the rope taut -> the hand lets cable out (g grows, the loop nearest the hand shrinks).
//    Walking back makes the rope near the hand go slack -> it is wound in (g shrinks, a loop grows).
//  * When the coil is empty and the cable has no slack left, the arm is pulled toward the cable first, and what
//    the arm cannot give is taken out of the character's position: the end of the cable stops you.
//  * Throw: the pass pins are let go and the coil gets the throw velocity: the loops fly as they hang.
//  * Plug: the plug is drawn to the socket and pinned there; the rest of the coil drops from the hand.
import * as THREE from 'three';
import { RopeSim, closestSegSeg } from '../rope.js';
import { RopeMesh, makeRopeTextures } from '../ropeMesh.js';
import { smoothDampV } from './smooth.js';

export const CABLE = {
  length: 14, spacing: 0.1, radius: 0.02, skin: 0.005, mass: 2.0, plugMass: 0.45,
  substeps: 14, compliance: 1e-8, bendCompliance: 0.004, damping: 0.5, gravity: 9.81,
  coilDampH: 10, coilDampV: 3, // 1/s: how fast the coiled loops stop swinging / bobbing relative to the hand
  internalDamp: 35,     // 1/s: waves along the cable fade (see rope.js)
  groundDrag: 3,        // 1/s: cable lying on the floor loses its speed
  farFree: 0.8,         // m from the hand within which the cable on the floor moves freely
  farInertia: 30,       // how much heavier (for the solver) cable resting on the floor is from the midpoint to the generator
  farDrag: 4,           // ... and how much more it is dragged there (x groundDrag)
  selfCollide: true,    // the cable collides with itself (segment against segment, at its drawn thickness)
  throwPlug: 1.4, throwHand: 1, // a throw: the plug end's speed, and the coil's at the hand's end, times the aimed speed
  throwFree: 1.5,       // s after a throw during which it does not: the loops of a flying coil must not lock into
                        // each other (it would hang on the fence in a tangle); overlaps are eased apart afterwards
  throwBodyFree: 0.5,   // s after a throw during which the body's colliders do not push the cable at all: the loops
                        // leaving the hand pass the arm and chest without catching on them
  coilBend: 0.03,     // the coiled part bends more easily than the rest (bendCompliance): the loops hang limp
  friction: 0.5,        // on the floor
  frictionObs: 0.1,     // on the fence, walls, crates: low, or a cable draped over a rail locks up (capstan effect)
  coilMax: 5,           // m: the most cable kept coiled in the hand. More than that is pulled through and let go.
  payGain: 15, payMax: 8, // letting the coil out: m/s per metre of missing slack, and the most (m/s)
  payMargin: 0.5,       // m of slack left between generator and hand when the coil starts to unwind
  coilR: 0.15,          // loop length / 2 pi: one hand-over-hand pull per loop
  flow: 2.25,           // m/s: how fast the loose end comes in through the hands (steadily, not in pulls). 1.25 x the
                        // original 1.8, with strokeHz, windHz and gripSpeed below, so the hands keep pace with it
  flowRipple: 0,        // how much that speed goes up and down with the hands' turns (0 = perfectly even)
  intakeMax: 2.6,       // m/s: the fastest the cable is drawn through the open hand
  passFlow: 1.3,        // m/s: cable let out behind the right hand while more than coilMax is still to come
  strokeHz: 1.125,      // hand-over-hand pulls per second while taking the loose end in (1.25 x 0.9)
  gripSpeed: 4,         // m/s: a particle the left hand takes goes to the palm at this speed, from where it hangs (kept at
                        // 4 when the winding was made 1.25 x faster: 5 stretched the cable at the hand more as winding began)
  reelTaper: 3,         // m: over the last metres of the loose end the reel slows down (to 35 % at the plug)
  reelSideDamp: 7,      // 1/s: sideways damping of the loose end while it is pulled in (see rope.js sideDamp)
  looseInertia: 0,      // like farInertia, for the loose end. OFF: tried at 8, the far end snapped (17-35 m/s) when
                        // a heavy particle lifted off the floor and turned light again
  reel: 2.6,            // m/s the loose end is wound in, hand over hand, after picking the cable up
  windSlack: 1.3, windStop: 0.9, windDelay: 1.5, // wind slack back in: when more than windSlack (m) has been to spare
                                                 // for windDelay (s); until windStop is left
  handSmooth: 0.07,     // s: how quickly the hand follows where it should be (a spring, see smooth.js)
  handMaxSpeed: 7,      // m/s, relative to the body
  liftSpeed: 2.6,       // m/s the hand moves for the first moments after taking hold (lifting the cable, not snatching it)
  pushSpeed: 3,         // m/s: the fastest the hard stop puts the body back
  softFree: 1.8,        // m/s: up to this speed nothing slows you before the cable is taut (walking: you walk into its end)
  softStop: 9,          // 1/s: speed allowed away from the cable per metre of slack left (the soft stop)
  tugW: 5.5, tugZ: 0.35, tugX: 0.1, // the arm and torso as a spring between the cable's end and the body's mass (see update):
                        // its frequency (rad/s), its damping ratio, and the stretch (m) at which it is twice as stiff
  giveFrom: 0.3, giveMax: 0.04, // m: slack below which the arm starts to trail back, and how far it does
  slackMin: 0.006,      // m of slack left when the cable counts as run out (a straight line, in effect)
  windHz: 1.5625,       // the most hand-over-hand pulls per second the arms make (1.25 x 1.25)
  payOut: 0.93, windIn: 0.66, // straightness of the last 1.4 m at the hand: above -> pay out, below -> wind in
  armReach: 0.5,        // how far from the shoulder the hand may be pulled by a taut cable
  minHeld: 8,           // particles from the generator that can never be wound in
};
const SLACK_N = 14, PASS_N = 5, PASS_LEAD = 4;
export const GATHER = 0.5;  // the part of a hand-over-hand turn in which the left hand grips and brings the cable in
                            // (half: the hand goes round at a steady rate, out below and back over the top)
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _e = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0), _m = new THREE.Vector3(), _dir = new THREE.Vector3();

export class Cable {
  constructor(scene, level, renderer, low) {
    this.level = level;
    this.low = !!low; // phones: self collision on every other substep
    this.sim = new RopeSim();
    this.n = Math.round(CABLE.length / CABLE.spacing) + 1;
    this.rest = CABLE.length / (this.n - 1);
    const tex = makeRopeTextures(128);
    tex.map.anisotropy = tex.normalMap.anisotropy = renderer.capabilities.getMaxAnisotropy();
    this.mat = new THREE.MeshStandardMaterial({ color: 0xf2b21f, map: tex.map, normalMap: tex.normalMap, roughness: 0.6 });
    this.mesh = new RopeMesh(this.mat, low ? { radial: 6, sub: 2 } : { radial: 8, sub: 2 });
    this.mesh.setCount(this.n);
    scene.add(this.mesh.mesh);
    // pass pins: which particles sit in the fist when coiled. From the plug end: a short tail with the plug, then
    // a pair every 0.8 to 1.1 m (uneven, so the loops differ in size and swing out of step). Each pass has its own
    // place in the bundle (ox, oy across the fist).
    this.pass = [];
    this.passAt = new Int16Array(this.n).fill(-1);
    for (let i = this.n - 5, k = 0; i > CABLE.minHeld + 2; i -= [9, 10, 8, 11, 9, 10][k % 6], k++) {
      const r = 0.026 * Math.sqrt(k), a = k * 2.4; // (one cable's width apart: the loops do not overlap in the fist)
      this.passAt[i] = k;
      this.pass.push({ i, ox: r * Math.cos(a), oy: r * Math.sin(a), on: false, in: false, a: new THREE.Vector3(), b: new THREE.Vector3() });
    }
    this.farK = 0;
    this.far = new Float32Array(this.n);   // 0..farDrag: how far 'down the line' from the hand a floor particle is
    this.wScale = new Float32Array(this.n).fill(1);
    this.feedDir = new THREE.Vector3(0, 0, 1); this.feedDirOk = false; // (see reachPoint)
    this.grab = -1; this.grabPt = new THREE.Vector3(); this.wasOut = true; this.reelEase = 1; // the left hand's particle
    this.palmPrev = new THREE.Vector3(); this.palmD = new THREE.Vector3(); this.palmOk = false; this.gapMax = 0;
    this.windWait = 0; this.windingIn = false; this.windV = 0;
    this.plugLower = 0; this.tPos = 0; this.flowV = 0; this.tailDir = new THREE.Vector3(1, 0, 0); this.tailOff = new THREE.Vector3();
    this.cPos = 0; this.grabDir = new THREE.Vector3(0, -1, 0); this.grabOff = new THREE.Vector3(); this.engaged = false; this.passAcc = 0;                // ... and its place on the cable
    this.feedS = new THREE.Vector3(); this.feedV = new THREE.Vector3(); this.feedSOk = false; // ... followed smoothly
    this.feedPt = new THREE.Vector3();     // where the loose end is reeled to: the left hand while winding, else the right
    this.pinPt = new THREE.Vector3();      // where particle g is held
    this.inI = -1; this.inPt = new THREE.Vector3(); this.inDir = new THREE.Vector3(0, -1, 0); this.inOff = new THREE.Vector3();
    this.payV = 0; this.needV = 0; this.slPrev = 99; this.pinBase = new THREE.Vector3(); this.gPos = 0; this.outDir = new THREE.Vector3(-1, 0, 0); this.gOff = new THREE.Vector3(); // (see update)
    this.plugTo = null;                    // the plug on its way into the socket
    // the plug on the free end
    this.plug = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.13, 12).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x20232b, roughness: 0.5 }));
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.06, 10).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xb8bcc8, metalness: 0.9, roughness: 0.3 }));
    tip.position.z = 0.09;
    body.castShadow = true;
    this.plug.add(body, tip);
    scene.add(this.plug);
    this.hand = new THREE.Vector3();   // where the hand is: what is drawn, and where the cable is held
    this.handT = new THREE.Vector3();  // where it should be (pose + what a taut cable takes): the hand follows this
    this.handV = new THREE.Vector3();  // the hand's velocity relative to the body
    this.gripOff = new THREE.Vector3(); // just after taking hold: from the hand to where the cable lay (fades out)
    this.pullDir = new THREE.Vector3(); // hand -> rope, when taut
    this.pull = new THREE.Vector3();    // how far the taut cable holds the hand off its carry pose
    // the end of the cable as a wall: while `on`, the character may not be further along n (horizontal, away from
    // the cable) than p0. Set when the arm has no more give; released by walking 12 cm back toward the cable.
    this.limit = { on: false, n: new THREE.Vector3(), p0: new THREE.Vector3() };
    this.soft = { on: false, n: new THREE.Vector3(), vmax: 0 , acc: 0 }; // the soft stop before it (see update)
    this.give = 0; this.giveT = 0; this.tugStretch = 0; this.ended = false; this.pullDirOk = false;
    this.taut = false; this.slack = 99;
    this.way = new THREE.Vector3();        // where the cable runs to from the hand: the last corner, or the generator
    this.tailTarget = new THREE.Vector3(); // where the loose end's gripped particle is this frame (reeling in)
    this.reset();
  }

  // way: optional start layout, a list of [x, y, z] the cable runs through from the generator (it is cut off, or
  // runs straight on, where its 14 m end). Default: out of the generator and a lazy S across the yard.
  reset(way) {
    const { n, rest, level } = this, A = level.anchor;
    // start shape: out of the generator, down to the ground, then a lazy S across the yard. Sampled by arc length
    // so every segment starts at its rest length.
    const curve = (t) => {
      const x = A.x + 8.7 * t;
      return [x, Math.max(CABLE.radius, A.y - 5 * t), A.z + 0.9 * Math.min(1, t * 6) + 1.5 * Math.sin(t * Math.PI * 2 * 2.1) * Math.min(1, t * 5)];
    };
    let poly = null;
    if (way) { // a polyline: t runs along it by length
      const W = [[A.x, A.y, A.z], ...way], seg = [0];
      for (let i = 1; i < W.length; i++) seg.push(seg[i - 1] + Math.hypot(W[i][0] - W[i - 1][0], W[i][1] - W[i - 1][1], W[i][2] - W[i - 1][2]));
      poly = (t) => {
        const s = t * seg[seg.length - 1];
        let i = 1; while (i < W.length - 1 && seg[i] < s) i++;
        const u = (s - seg[i - 1]) / (seg[i] - seg[i - 1] || 1e-9);
        return [0, 1, 2].map((c) => W[i - 1][c] + (W[i][c] - W[i - 1][c]) * u);
      };
    }
    const N = 3000, P = [], cum = [0];
    for (let k = 0; k <= N; k++) {
      P.push((poly || curve)(k / N));
      if (k) cum.push(cum[k - 1] + Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1], P[k][2] - P[k - 1][2]));
    }
    const pts = [];
    for (let i = 0, j = 0; i < n; i++) {
      const s = i * rest;
      while (j < N - 1 && cum[j + 1] < s) j++;
      const t = (s - cum[j]) / (cum[j + 1] - cum[j] || 1e-9);
      pts.push([0, 1, 2].map((c) => P[j][c] + (P[j + 1][c] - P[j][c]) * t));
    }
    pts[0] = [A.x, A.y, A.z];
    this.sim.init(pts, rest, n / CABLE.mass, CABLE.radius + CABLE.skin);
    this.setMasses();
    // nothing may start inside the floor: being pushed out in one substep would launch it (the plug is thicker)
    for (let i = 0; i < n; i++) this.sim.pos[3 * i + 1] = Math.max(this.sim.pos[3 * i + 1], this.sim.rad[i]);
    this.sim.prev.set(this.sim.pos);
    this.held = false; this.plugged = false;
    this.pull.set(0, 0, 0); this.limit.on = false; this.taut = false; this.soft.on = false; this.give = 0; this.ended = false; this.pullDirOk = false;
    this.settle = 0; this.bodyPrev = null; this.handInit = false; this.handV.set(0, 0, 0); this.gripOff.set(0, 0, 0); this.windRate = 0;
    this.g = n - 1; this.gPos = n - 1; this.gOff.set(0, 0, 0); this.tail = n; this.reelV = 0; this.reelF = 0; this.reelOk = true; this.bodyDx = this.bodyDz = 0; this.windAcc = 0; this.slack = 99;
    this.tension = 0;        // 0..1, how hard the cable pulls on the hand
    this.blocked = 0;        // metres the character was held back this frame
    this.windW = 0; this.windPhase = 0; this.windHold = 0; // winding into the coil: 0..1, cycles, s since the last bit
    for (const P of this.pass) P.on = P.in = false;
    this.selfOff = 0; this.bodyOff = 0;
    this.plugTo = null; this.gFeed = 0; this.gFeedHold = 9; this.pinPt.copy(this.hand);
    this.kin = [{ i: 0, x: A.x, y: A.y, z: A.z }];
  }
  setMasses() {
    const { sim, n } = this;
    sim.wBase.fill(n / CABLE.mass);
    sim.wBase[n - 1] = 1 / CABLE.plugMass;
    sim.rad.fill(CABLE.radius + CABLE.skin); // (collides a little fatter than it is drawn: the mesh never touches)
    sim.rad[n - 1] = 0.04;
  }
  get coilLen() { return this.held ? (this.tail - 1 - this.g) * this.rest : 0; }
  get plugInHand() { return this.held && this.tail === this.n; }
  get outLen() { return (this.held ? this.g : this.n - 1) * this.rest; }
  p(i, out) { return out.fromArray(this.sim.pos, 3 * i); }

  // a point on the cable `dist` metres from the hand, on the side it is being wound in from (the loose end while it
  // is reeled in after a pick-up, otherwise the generator side)
  feed(dist, out) {
    const k = Math.max(1, Math.round(dist / this.rest));
    const i = this.tail < this.n ? Math.min(this.n - 1, this.tail + k) : Math.max(0, this.g - k);
    return this.p(i, out);
  }
  // ... and the steady version of it, for the hands and the body to aim at: `dist` along the smoothed direction
  // the cable comes in from
  reachPoint(dist, out) { return out.copy(this.hand).addScaledVector(this.feedDirOk ? this.feedDir : _e.set(0, 0, 1), dist); }
  // nearest cable particle to a point that can be picked up
  nearest(pt, maxD) {
    const { sim, n } = this, p = sim.pos;
    let best = -1, bd = maxD * maxD;
    for (let i = CABLE.minHeld; i < n; i++) {
      const dx = p[3 * i] - pt.x, dy = p[3 * i + 1] - pt.y, dz = p[3 * i + 2] - pt.z, d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  pickUp(i, hand) {
    if (this.plugged) return false;
    this.held = true;
    this.g = Math.max(CABLE.minHeld, Math.min(this.n - 1, i)); this.gPos = this.g; this.gOff.set(0, 0, 0); this.inI = -1; this.windWait = 0; this.windingIn = false; this.windV = 0;
    this.tail = Math.min(this.n, this.g + 1); // nothing coiled yet: the rest is reeled in from here (see update)
    this.reelV = 0; this.reelF = 0; this.reelOk = true; this.bodyDx = this.bodyDz = 0; this.windAcc = 0; this.passing = false; this.slackOut = 99;
    if (this.tail < this.n) { this.p(this.tail, this.tailTarget); this.tailOff.copy(this.tailTarget).sub(this.hand); } else this.tailOff.set(0, 0, 0);
    this.engaged = false; this.flowV = 0;
    this.grab = -1; this.reelOn = false; this.passAcc = 0; this.reelEase = 1; this.plugLower = 0;
    for (const P of this.pass) P.on = P.in = false;
    // The hand is where it has reached to (it follows its pose smoothly, held or not: see update). The cable's
    // particle comes the last bit to it (gripOff fades out), then both go to the carry pose slowly (settle).
    this.p(this.g, this.gripOff).sub(this.hand);
    this.feedPt.copy(this.hand); this.pinPt.copy(this.hand).add(this.gripOff); this.gFeed = 0; this.gFeedHold = 9; this.feedSOk = false; this.feedDirOk = false;
    this.pull.set(0, 0, 0);
    this.settle = 0.7;
    return true;
  }
  // let go: the coil is already real cable, it just falls
  drop() {
    if (!this.held) return;
    this.held = false; this.tail = this.n;
  }
  // let go with a velocity: the loops fly as they hang, and the trailing cable unwinds them
  throw(vel) {
    if (!this.held) return;
    const { sim, g, n } = this, v = sim.vel;
    // The plug end leads: it gets throwPlug times the aimed speed, and the coil behind it less and less toward the
    // hand (throwHand times at the hand's end, rising with the square of the way along), so the plug flies out in
    // front and draws the loops after it, the way a rope with a weight on its end is thrown. (Slowing the loops
    // instead was worse: they fell on the near side and pulled the plug back.) (Before, every loop got the same speed and
    // the plug, somewhere in the bundle, could be held back on the near side while the loops went over.)
    const lead = Math.max(1, n - 1 - g);
    for (let i = g; i < this.tail; i++) {
      const u = Math.min(1, (i - g) / lead + (n - 1 - i < 6 ? 1 : 0)), f = CABLE.throwHand + (CABLE.throwPlug - CABLE.throwHand) * u * u;
      v[3 * i] = vel.x * f; v[3 * i + 1] = vel.y * f; v[3 * i + 2] = vel.z * f;
    }
    // the cable just behind the hand follows through (fading out), so the first metre does not yank the bundle back
    for (let k = 1; k <= 10 && g - k > 0; k++) {
      const f = 1 - k / 11, i3 = 3 * (g - k);
      v[i3] += vel.x * f; v[i3 + 1] += vel.y * f; v[i3 + 2] += vel.z * f;
    }
    this.held = false; this.tail = this.n;
    this.selfOff = CABLE.throwFree;
    this.bodyOff = CABLE.throwBodyFree; // (see main.js stepBody)
  }
  // the plug must be in the hand (not still on the floor, being reeled in)
  canPlug() { return this.plugInHand; }
  // Works if the hand has got the plug to the socket, or there is enough spare cable in the coil to reach from the
  // hand. (If the cable is too short the taut cable has held the hand back, and this fails.)
  plugIn() {
    if (!this.plugInHand) return false;
    const S = this.level.socket.pos, d = this.hand.distanceTo(S);
    if (d > 0.3 && this.coilLen + 0.3 < d) return false;
    this.held = false; this.plugged = true; this.tail = this.n;
    this.plugTo = this.p(this.n - 1, new THREE.Vector3()); // glides into the socket (see update)
    this.level.setPower(true);
    return true;
  }
  unplug(hand) {
    if (!this.plugged) return;
    this.plugged = false; this.plugTo = null;
    this.level.setPower(false);
    this.pickUp(this.n - 1, hand);
  }

  sideDamp() { const D = this._sd || (this._sd = { from: 0, to: 0, k: 0 }); D.from = Math.max(this.tail, this.grab) + 1; D.to = this.n; D.k = CABLE.reelSideDamp; return D; }
  // the coil's damping for this frame: its particles, and the hand's velocity they are damped toward
  coilDamp(dt) {
    const D = this._cd || (this._cd = { bend: 0, from: 0, to: 0, kh: 0, kv: 0, vx: 0, vy: 0, vz: 0, hx: 0, hy: 0, hz: 0, ok: false });
    const H = this.hand;
    if (D.ok && dt > 0) { D.vx = (H.x - D.hx) / dt; D.vy = (H.y - D.hy) / dt; D.vz = (H.z - D.hz) / dt; } else D.vx = D.vy = D.vz = 0;
    if (D.vx * D.vx + D.vy * D.vy + D.vz * D.vz > 400) D.vx = D.vy = D.vz = 0; // (the hand was put somewhere else)
    D.hx = H.x; D.hy = H.y; D.hz = H.z; D.ok = true;
    D.from = this.g + 1; D.to = this.grab > this.tail ? this.grab : this.tail; // (the piece between the two hands too) D.kh = CABLE.coilDampH; D.kv = CABLE.coilDampV; D.bend = CABLE.coilBend;
    return D;
  }

  // the hand rides with the body: what the character moved since last frame is added to it
  // (and turned with it: the hand stays where it is relative to the body when the body turns)
  carry(player) {
    if (this.bodyPrev) {
      const H = this.hand, V = this.handV, B = this.bodyPrev;
      let a = player.yaw - this.yawPrev; a = Math.atan2(Math.sin(a), Math.cos(a));
      const c = Math.cos(a), sn = Math.sin(a), x = H.x - B.x, z = H.z - B.z;
      const nx = player.pos.x + x * c + z * sn, nz = player.pos.z - x * sn + z * c;
      this.bodyDx = nx - H.x; this.bodyDz = nz - H.z;
      H.x = nx; H.z = nz;
      const vx = V.x * c + V.z * sn; V.z = -V.x * sn + V.z * c; V.x = vx;
    } else { this.bodyPrev = new THREE.Vector3(); this.bodyDx = this.bodyDz = 0; }
    this.bodyPrev.copy(player.pos); this.yawPrev = player.yaw;
  }

  // How the energy of a hand's movement is taken out along the cable (while it is held). Three things, all in the
  // solver (rope.js), none of them touching the cable's length:
  //   1. internal damping (internalDamp): waves fade as they travel, everywhere
  //   2. ground drag (groundDrag): cable lying on the floor stops when nothing pulls it
  //   3. resting inertia: cable lying on the floor is heavier for the solver the further it is from the hand, from
  //      1x within `farFree` metres up to (1 + farInertia)x from the MIDPOINT between the hand and the generator
  //      onward (this.far, 0..1 per particle). When the hand moves, the slack near the hand is what gives; the far
  //      half only follows once the cable between has gone straight, as a real cable's weight and grip on the floor
  //      make it. (It is also dragged more: dragFar.)
  // k (0..1) fades it out while the character walks: dragging the cable along must not leave the far half behind
  // (it would be stretched a little and creep for seconds after you stop).
  farField(k) {
    const { sim, n, g, rest } = this, p = sim.pos, far = this.far, ws = this.wScale;
    const half = Math.max(CABLE.farFree + 1, 0.5 * g * rest), span = half - CABLE.farFree;
    for (let i = 0; i < n; i++) {
      let a = 0;
      if (i < g && p[3 * i + 1] <= sim.rad[i] + 0.006) { // on the floor, on the generator's side of the hand
        const t = Math.min(1, Math.max(0, ((g - i) * rest - CABLE.farFree) / span));
        a = t * t * (3 - 2 * t);
      }
      a *= k;
      far[i] = a * CABLE.farDrag;
      ws[i] = 1 / (1 + CABLE.farInertia * a);
      // ... and the same for the loose end while it is pulled in: its far part, resting on the floor, starts
      // moving last, when the cable between has been taken up (not the whole end at once, at the first tug)
      if (i > this.tail && this.tail < n && p[3 * i + 1] <= sim.rad[i] + 0.006) {
        const sp2 = Math.max(CABLE.farFree + 1, 0.5 * (n - 1 - this.tail) * rest) - CABLE.farFree;
        const t = Math.min(1, Math.max(0, ((i - this.tail) * rest - CABLE.farFree) / sp2));
        ws[i] = 1 / (1 + CABLE.looseInertia * k * t * t * (3 - 2 * t));
      }
    }
  }

  // How much cable is to spare: its length from the generator to the hand, minus the shortest way it could run
  // there round the things it really has to go round. That way is a polyline: generator -> corners -> hand.
  //  1. candidates: every stretch of cable in contact with a level box (its first, middle and last particle)
  //  2. pulled tight: a candidate is dropped if the straight line between its neighbours is clear (level.segFree):
  //     then the cable is only lying against something there, and would lift off it if pulled.
  // (Step 2 matters: the cable hangs down the generator's own side to the floor. Counted as a corner, that half
  // metre made the way look 25 cm longer than it is, and the cable "ran out" lying slack on the floor.)
  // The floor never counts: a cable lying on it lifts off when pulled. Leaves the last point before the hand in
  // this.way.
  slackTo(hand) {
    const { sim, level, g, rest } = this, p = sim.pos, nrm = this._nrm || (this._nrm = [0, 0, 0]);
    const P = this._pts || (this._pts = []);
    let m = 0;
    const add = (x, y, z) => { (P[m] || (P[m] = new THREE.Vector3())).set(x, y, z); m++; };
    add(p[0], p[1], p[2]);
    let run = -1;
    for (let i = 1; i <= g; i++) {
      // (touching a box, or the body's colliders: a cable that runs round the body is as short as one round a post)
      const touching = i < g && (level.sdf(p[3 * i], p[3 * i + 1], p[3 * i + 2], nrm) < sim.rad[i] + 0.012 || (sim.capHit && sim.capHit[i] === 1));
      if (touching) { if (run < 0) { run = i; add(p[3 * i], p[3 * i + 1], p[3 * i + 2]); } }
      else if (run >= 0) {
        const last = i - 1;
        if (last - run >= 2) { const k = (run + last) >> 1; add(p[3 * k], p[3 * k + 1], p[3 * k + 2]); }
        if (last > run) add(p[3 * last], p[3 * last + 1], p[3 * last + 2]);
        run = -1;
      }
    }
    add(hand.x, hand.y, hand.z);
    for (let again = true; again && m > 2;) {
      again = false;
      for (let k = 1; k < m - 1; k++) {
        if (!level.segFree(P[k - 1], P[k + 1]) || !this.capsFree(P[k - 1], P[k + 1])) continue;
        const dropped = P[k];
        for (let j = k; j < m - 1; j++) P[j] = P[j + 1];
        P[m - 1] = dropped; m--; again = true; k--;
      }
    }
    let len = 0;
    for (let k = 1; k < m; k++) len += P[k].distanceTo(P[k - 1]);
    this.way.copy(P[m - 2]);
    return g * rest - len;
  }

  // Does the straight line a -> b miss the body's colliders? (see slackTo)
  capsFree(a, b) {
    const caps = this.level.capsules;
    if (!caps) return true;
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, st = this._st || (this._st = [0, 0]);
    for (const k of caps) {
      if (k.off) continue;
      const R = k.r + CABLE.radius - 0.015;
      if (closestSegSeg(a.x, a.y, a.z, ux, uy, uz, k.ax, k.ay, k.az, k.bx - k.ax, k.by - k.ay, k.bz - k.az, st) >= R * R) continue;
      if (k.minY && a.y + uy * st[0] < k.minY) continue;
      return false;
    }
    return true;
  }

  // One frame. want: where the hand would like to be (carry pose); shoulder: the arm's root; player: { pos, vel }.
  // Leaves the final hand position in this.hand and may move the player back (end of the rope).
  // constrain(p): clamps a hand position to what the arm can do (joint limits), in place.
  // leftPalm: where the left hand is (it takes the incoming cable while winding); axis: the fist's grip axis.
  // busy: the hands are doing something else (aiming, throwing): no winding in meanwhile.
  update(dt, want, shoulder, player, constrain, leftPalm, axis, busy) {
    const { sim, n, rest, level } = this, p = sim.pos;
    this.blocked = 0;
    let tension = 0, wound = 0; // (wound: particles taken into the coil this frame)
    if (this.held) {
      // the hand: where the pose wants it, plus how far the taut cable has pulled it off that (this.pull persists
      // from frame to frame, so a taut cable holds the arm back steadily instead of yanking it every frame)
      // The hand goes to that place at a limited speed, measured in the body's frame (so it keeps up when you run):
      // slowly just after taking hold, and never in one jump, whatever the pose or the limits ask for.
      const hand = this.hand, HT = this.handT;
      this.carry(player);
      HT.copy(want).add(this.pull);
      constrain?.(HT);
      // The hand never goes to that place directly: it follows it as a critically damped spring, in the body's
      // frame (so it keeps up when you run). Slowly just after taking hold: the cable is lifted, not snatched.
      smoothDampV(hand, HT, this.handV, this.settle > 0 ? 0.2 : CABLE.handSmooth, this.settle > 0 ? CABLE.liftSpeed : CABLE.handMaxSpeed, dt);
      this.settle = Math.max(0, this.settle - dt);
      // (lo / hi: the coiled particles nearest the hand's own particle g and nearest the loose end that are held in
      // the right fist)
      let lo = this.tail, hi = this.g;
      for (const P of this.pass) if (P.on) { if (P.i < lo) lo = P.i; if (P.i + 1 > hi) hi = P.i + 1; }
      const toward = (out, w, room) => {
        out.copy(hand);
        if (!leftPalm || w < 0.001) return out;
        _c.subVectors(leftPalm, hand).multiplyScalar(w);
        const l = _c.length(), max = Math.max(0, room * rest * 0.8);
        return out.addScaledVector(_c, l > max ? max / l : 1);
      };
      // --- taking the loose end in: HAND OVER HAND, as a steady flow. The cable runs through BOTH hands, each holding
      // it at a point that slides along it (a cable coordinate in particles, not a whole particle):
      //   cPos  where the left hand is on the cable
      //   tPos  where the right hand is: everything before it is the coil
      // The cable comes in at `flow` (a speed that eases in, and only ripples a little with the hands' turns): cPos
      // moves on at that speed all the time, whether the left hand is going out or coming back. The right hand
      // takes up whatever is more than the gap between the hands needs (tPos follows cPos - gap), so the piece
      // between the hands stays just long enough and what has come in becomes coil at once, loop by loop.
      // So the cable beyond the hands moves at a steady speed. (An earlier version tied the intake to the gap
      // between the hands: the cable was jerked from rest to 2 m/s and stopped again on every turn.) If the left
      // hand goes out faster than the cable flows, the cable keeps up with it, so it is never stretched.
      // What is pinned, per hand, is the first particle beyond it, at its fraction of a spacing from the hand along
      // its own line to it: it slides in, and the next one, one spacing further on, takes over where it already is.
      if (this.tail < n) {
        const T = this.tailTarget, G = this.grabPt;
        let tFresh = false, done = false;
        if (this.plugLower > 0) {
          // the plug has come in: the right hand lets it down to where it will hang (a little below the fist, on
          // the last short piece of cable) and only then lets go of it, so it does not drop and swing
          T.x += this.bodyDx; T.z += this.bodyDz;
          const k = 1 - this.plugLower / 0.7;
          _c.copy(hand); _c.y -= 0.36 * k * k * (3 - 2 * k);
          _c.sub(T);
          const d = _c.length(), st = 1.5 * dt; if (d > st) T.addScaledVector(_c, st / d); else T.add(_c);
          this.grab = -1; this.reelOn = false; this.engaged = false; this.tailOff.set(0, 0, 0);
          if ((this.plugLower -= dt) <= 0) { this.plugLower = 0; this.tail = n; }
          done = true;
        } else if (!(this.settle <= 0.2 && leftPalm && !busy)) { this.grab = -1; this.reelOn = false; this.engaged = false; } // (still lifting it, or the hands are busy)
        else {
          if (!this.reelOn) { this.reelOn = true; this.engaged = false; this.grab = -1; this.wasOut = true; this.flowV = 0; }
          const gapU = (leftPalm.distanceTo(hand) + 0.04) / rest; // cable needed between the hands, in particles
          // First the left hand has to get to the cable: it comes to the right hand (the start of a turn, where
          // the cable is), and only then does the winding begin. Until then nothing is taken.
          if (!this.engaged) {
            this.windPhase = GATHER;
            if (leftPalm.distanceTo(hand) < 0.22) { this.engaged = true; this.tPos = this.tail; this.cPos = Math.min(n - 1, this.tail + Math.max(1.2, gapU)); this.gapMax = gapU; }
          }
          if (this.engaged) {
            // how hard the cable beyond resists (it is dragging a lot, or is caught): the flow gives way to it
            const i0 = Math.max(this.tail, Math.min(n - 2, Math.ceil(this.cPos)));
            let st = 0, sc = 0;
            for (let i = i0; i < Math.min(n - 1, i0 + 3); i++, sc++) st += Math.hypot(p[3 * i + 3] - p[3 * i], p[3 * i + 4] - p[3 * i + 1], p[3 * i + 5] - p[3 * i + 2]) / rest;
            this.reelEase = THREE.MathUtils.clamp(1 - ((sc ? st / sc : 1) - 1.03) / 0.25, 0.3, 1);
            // the flow: eases to its speed; a little faster as the left hand goes out, a little slower as it comes
            // back; slower over the last metres (a short end pulled fast whips)
            const u = this.windPhase - Math.floor(this.windPhase), out = u >= GATHER;
            const tp = Math.min(1, ((n - 1 - this.cPos) * rest) / CABLE.reelTaper);
            const fWant = CABLE.flow * this.reelEase * (0.5 + 0.5 * tp * tp * (3 - 2 * tp)) * (1 + CABLE.flowRipple * Math.sin(2 * Math.PI * (u - GATHER)));
            this.flowV += (fWant - this.flowV) * Math.min(1, dt * 2.5);
            // What has to be steady is the cable BEYOND the left hand. That hand holds the cable and goes out and back
            // along it, so its own motion along the cable is added to the flow: going out it slides forward on the
            // cable, coming back it slides back, and the cable beyond comes at the flow's speed the whole time.
            // (With the flow alone the cable beyond was carried back and forth by the hand: 0.1 to 3.5 m/s.)
            let along = 0;
            if (this.palmOk) along = THREE.MathUtils.clamp((leftPalm.x - this.palmPrev.x) * this.grabDir.x + (leftPalm.y - this.palmPrev.y) * this.grabDir.y + (leftPalm.z - this.palmPrev.z) * this.grabDir.z, -0.08, 0.08);
            this.cPos = Math.min(n - 1, Math.max(this.tail + 0.2, this.cPos + (this.flowV * dt + along) / rest));
            // The piece between the hands is kept as long as the widest the hands get (plus a little): taut when
            // they are apart, a hanging loop when they come together. The right hand takes up the rest: that is
            // where the uneven part of the intake goes, into the coil, where it pulls on nothing.
            this.gapMax = Math.max(gapU, this.gapMax - (0.25 * dt) / rest);
            this.tPos = Math.max(this.tPos, Math.min(this.cPos - this.gapMax - 0.6, n - 2.2));
            if (this.cPos < this.tPos + gapU) this.cPos = Math.min(n - 1, this.tPos + gapU); // (never shorter than the gap)
            const nt = Math.max(this.tail, Math.min(n - 2, Math.ceil(this.tPos - 1e-6)));
            if (nt !== this.tail) { wound += nt - this.tail; this.tail = nt; tFresh = true; }
            // the plug: when it is in the left palm, the left hand brings it over and the right hand takes it
            if (this.cPos >= n - 1 - 1e-4 && out && !this.wasOut && this.grab === n - 1) {
              wound += n - 1 - this.tail;
              this.tail = n - 1; T.copy(G); this.tailOff.set(0, 0, 0);
              this.plugLower = 0.7; this.grab = -1; this.reelOn = false; this.engaged = false;
              done = true;
            }
            this.wasOut = out;
          }
        }
        if (!done) {
          // the right hand's particle: at its fraction of a spacing from the fist (at the fist while nothing flows)
          if (this.engaged) {
            if (tFresh) { this.p(this.tail, _c).sub(hand); if (_c.lengthSq() > 1e-8) this.tailDir.copy(_c).normalize(); }
            else if (this.tail < n - 1) { this.p(this.tail + 1, _c).sub(hand); if (_c.lengthSq() > 1e-6) this.tailDir.lerp(_c.normalize(), Math.min(1, dt * 6)).normalize(); }
            _c.copy(hand).addScaledVector(this.tailDir, Math.max(0, this.tail - this.tPos) * rest);
          } else _c.copy(hand);
          // (never PUT there: a particle that is somewhere else when it is taken closes the difference at a hand's pace)
          if (tFresh) this.p(this.tail, this.tailOff).sub(_c);
          { const ol = this.tailOff.length(); if (ol > 1e-6) this.tailOff.multiplyScalar(Math.max(0, ol - Math.max(CABLE.gripSpeed * dt, ol * (1 - Math.exp(-14 * dt)))) / ol); }
          T.copy(_c).add(this.tailOff);
          // the left hand's particle, the same way
          if (this.engaged) {
            const i1 = Math.max(this.tail + 1, Math.min(n - 1, Math.ceil(this.cPos - 1e-6)));
            const fresh = i1 !== this.grab;
            if (fresh) { this.grab = i1; this.p(i1, _c).sub(leftPalm); if (_c.lengthSq() > 1e-8) this.grabDir.copy(_c).normalize(); }
            else if (i1 < n - 1) { this.p(i1 + 1, _c).sub(leftPalm); if (_c.lengthSq() > 1e-6) this.grabDir.lerp(_c.normalize(), Math.min(1, dt * 6)).normalize(); }
            _c.copy(leftPalm).addScaledVector(this.grabDir, Math.max(0, i1 - this.cPos) * rest);
            if (fresh) this.p(i1, this.grabOff).sub(_c);
            { const ol = this.grabOff.length(); if (ol > 1e-6) this.grabOff.multiplyScalar(Math.max(0, ol - Math.max(CABLE.gripSpeed * dt, ol * (1 - Math.exp(-14 * dt)))) / ol); }
            G.copy(_c).add(this.grabOff);
            // (never further from the right hand's particle than the cable between the two)
            _c.subVectors(G, T);
            const l = _c.length(), room = (this.grab - this.tail) * rest * 0.98;
            if (l > room) G.copy(T).addScaledVector(_c, room / l);
          }
        }
        // Only the last coilMax metres are kept as a coil. Before that the cable goes THROUGH the hands: what comes
        // in at the front is let out on the generator's side at the same rate, a spacing at a time, so nothing is
        // wound up first and then dropped in one piece. The hand's own particle follows a few particles behind the
        // right hand's; each one that becomes it comes to the fist from where it is (gripOff).
        this.passing = this.tail < n && (n - this.tail) * rest > CABLE.coilMax - PASS_N * rest;
      } else { this.grab = -1; this.reelOn = false; this.engaged = false; this.passing = false; }
      if (leftPalm) { if (this.palmOk) this.palmD.subVectors(leftPalm, this.palmPrev); else this.palmD.set(0, 0, 0); this.palmPrev.copy(leftPalm); this.palmOk = true; }
      else { this.palmOk = false; this.palmD.set(0, 0, 0); }
      // --- where the hand holds the cable on the generator's side: gPos, a cable coordinate in particles that SLIDES
      // (like cPos and tPos on the other side). Letting cable out of the coil, winding slack in and passing cable
      // through all just move gPos, continuously; they never jump to the next particle.
      //   g = floor(gPos) is the particle that is pinned: the last one on the generator's side of the fist, at its
      //   fraction of a spacing out from the fist along the way the cable runs off. As cable is let out it slides
      //   out to one spacing; then the next one, coming out of the coil, takes over at the fist. A particle that is
      //   not there when its turn comes (it hangs in a loop below the fist) closes the difference at gripSpeed.
      // (Before, g went up a whole particle at a time and that particle was put in the fist at once: 10 cm steps,
      // each a jerk on the cable outside and on the loop it came from.)
      const gm = Math.min(this.gFeed, this.windW), gw = gm * gm * (3 - 2 * gm);
      toward(this.pinBase, gw, lo - this.g); // the fist, or toward the left one while slack is wound in through it
      this.gripOff.multiplyScalar(Math.exp(-9 * dt));
      // let cable out of the coil: ONLY when the cable between the generator and the hand has run out of slack (the
      // same geometric measure as the end-of-cable test). Walking away first drags the slack lying behind
      // straight; the coil starts to unwind when there is none left, and then gives exactly what is asked for.
      // (Safety valve: also if the last segment is stretched to 2.5 times its length: caught on something.)
      this.slackOut = 99;
      if (this.gPos < this.tail - 1) {
        const sl = this.slackOut = this.slackTo(this.pinPt);
        // (the speed it is let out at is eased: the slack measure flickers a little as the cable touches and
        // leaves things, and following it directly lets the cable out in fits)
        // How fast: as fast as the way to the hand is getting longer (needV: measured from how the slack changed
        // since last frame, eased), plus a little to bring the slack to payMargin. So it starts gently while a
        // third of a metre is still to spare, is up to speed when the slack is down to the margin, and the cable
        // is never pulled tight on the way. (Following the slack alone ran the cable at almost none: every flicker
        // of the measure stretched it for a frame, and it was snapped back.)
        if (this.slPrev < 90 && dt > 0) this.needV += (THREE.MathUtils.clamp(this.payV - this.windV + (this.slPrev - sl) / dt, 0, CABLE.payMax) - this.needV) * Math.min(1, dt * 6);
        let vWant = THREE.MathUtils.clamp(this.needV + (CABLE.payMargin - sl) * CABLE.payGain, 0, CABLE.payMax);
        if (this.p(this.g - 1, _a).distanceTo(this.pinPt) > rest * 2.5) vWant = Math.max(vWant, 6);
        this.payV += (vWant - this.payV) * Math.min(1, dt * (vWant > this.payV ? 9 : 5));
        if (this.payV > 1e-3) this.gPos = Math.min(this.tail - 1, this.gPos + (this.payV * dt) / rest);
        this.slPrev = sl;
      } else { this.payV = 0; this.needV = 0; this.slPrev = 99; }
      // Wind slack back in from the generator's side (you pulled the cable out and came back, or took it up with
      // a lot of it lying about): if more than windSlack is to spare for windDelay seconds, the hands start
      // winding and gather it into the coil, until only windStop is left to spare or the coil is full. It comes
      // in the way the loose end does: at `flow`, eased, through the left hand (gFeed moves the fist's point over
      // to it), whose own motion along the cable is added so the cable outside comes steadily.
      // (Before, this looked at how bent the last 1.4 m at the hand was. A cable hanging from the hand to the floor
      // never counted as bent enough, so after pulling it taut and walking back it was never wound in again.)
      {
        const S = this.gPos < this.tail - 1 ? this.slackOut : this.slack; // (99: not measured yet)
        const can = !busy && this.tail === n && S < 90 && this.settle <= 0 && this.gPos > CABLE.minHeld + SLACK_N + 1;
        if (!can) { this.windWait = 0; this.windingIn = false; }
        else if (!this.windingIn) {
          this.windWait = S > CABLE.windSlack ? this.windWait + dt : 0;
          if (this.windWait >= CABLE.windDelay && this.coilLen < CABLE.coilMax - 0.3) { this.windingIn = true; this.windWait = 0; }
        } else if (S < CABLE.windStop || this.coilLen >= CABLE.coilMax) this.windingIn = false;
        const wWant = this.windingIn ? CABLE.flow * THREE.MathUtils.clamp((S - CABLE.windStop) / 0.6, 0.3, 1) : 0;
        this.windV += (wWant - this.windV) * Math.min(1, dt * (wWant > this.windV ? 2.5 : 6));
        if (this.windV > 0.02) {
          const along = leftPalm && gw > 0.3 ? THREE.MathUtils.clamp(this.palmD.dot(this.outDir), -0.08, 0.08) * gw : 0;
          // (never past the last particle the hand can hold: the left hand's motion can be outward. Without this
          // bound gPos ran past the end, and the cable's end was then held up to 0.3 m OUTSIDE the fist: the cable
          // counted as run out with that much of it still slack.)
          this.gPos = THREE.MathUtils.clamp(this.gPos - (this.windV * dt + along) / rest, CABLE.minHeld + SLACK_N, this.tail - 1);
          this.gFeedHold = 0;
        } else this.gFeedHold += dt;
      }
      this.gFeed += ((this.gFeedHold < 0.25 ? 1 : 0) - this.gFeed) * Math.min(1, dt * 7);
      // passing through (more than coilMax still to come): let out behind at the rate it comes in
      if (this.passing && this.gPos < this.tail - 1 - PASS_N) this.gPos = Math.min(this.tail - 1 - PASS_N, this.gPos + (CABLE.flow * 1.3 * dt) / rest);
      // the pinned particle and its place
      {
        const ng = Math.max(CABLE.minHeld, Math.min(this.tail - 1, Math.floor(this.gPos + 1e-9)));
        const fresh = ng !== this.g;
        if (fresh) { if (ng < this.g) wound += this.g - ng; this.g = ng; }
        const B = this.pinBase;
        // the way the cable runs off from the fist: toward the particles outside it (eased); a particle taken up
        // from outside (winding in) brings its own direction
        if (fresh && this.p(this.g, _c).sub(B).lengthSq() > (0.4 * rest) ** 2) this.outDir.copy(_c).normalize();
        else if (this.g > 1) { this.p(this.g - 2, _c).sub(B); if (_c.lengthSq() > 1e-6) this.outDir.lerp(_c.normalize(), Math.min(1, dt * 6)).normalize(); }
        _c.copy(B).addScaledVector(this.outDir, THREE.MathUtils.clamp(this.gPos - this.g, 0, 1) * rest);
        if (fresh) this.p(this.g, this.gOff).sub(_c).sub(this.gripOff);
        { const ol = this.gOff.length(); if (ol > 1e-6) this.gOff.multiplyScalar(Math.max(0, ol - Math.max(CABLE.gripSpeed * dt, ol * (1 - Math.exp(-14 * dt)))) / ol); }
        this.pinPt.copy(_c).add(this.gOff).add(this.gripOff);
        // ... and the particle that comes out NEXT (g + 1) is pinned too, on the coil's side of the fist, sliding
        // in as the other slides out: it reaches the fist exactly when its turn comes. So the cable runs THROUGH
        // the fist, and at the moment one particle hands over to the next the two are exactly one spacing apart.
        // (With only the outgoing one pinned, the next one was wherever its loop had it, a few cm off: the cable
        // just outside the hand was tugged by that much at every hand-over, some 35 times a second.)
        const ni = this.g + 1;
        if (ni < this.tail && ni < n) {
          const freshIn = ni !== this.inI;
          if (freshIn) { this.inI = ni; this.p(ni, _c).sub(B); if (_c.lengthSq() > 1e-8) this.inDir.copy(_c).normalize(); }
          else if (ni + 1 < this.tail) { this.p(ni + 1, _c).sub(B); if (_c.lengthSq() > 1e-6) this.inDir.lerp(_c.normalize(), Math.min(1, dt * 6)).normalize(); }
          _c.copy(B).addScaledVector(this.inDir, Math.max(0, 1 - (this.gPos - this.g)) * rest);
          if (freshIn) this.p(ni, this.inOff).sub(_c);
          { const ol = this.inOff.length(); if (ol > 1e-6) this.inOff.multiplyScalar(Math.max(0, ol - Math.max(CABLE.gripSpeed * dt, ol * (1 - Math.exp(-14 * dt)))) / ol); }
          this.inPt.copy(_c).add(this.inOff);
        } else this.inI = -1;
      }
      const pin = this.pinPt;
      // The loose end's particle hangs on the hand by the cable between them (tail - hi segments, from the last loop
      // held in the fist, or from the hand's own particle): it may never be further away than that.
      if (this.tail < n) {
        const from = hi > this.g ? hand : pin, room = Math.max(1, this.tail - hi) * rest * 0.97;
        _c.subVectors(this.tailTarget, from);
        const l = _c.length();
        if (l > room) this.tailTarget.copy(from).addScaledVector(_c, room / l);
      }
    } else {
      // not holding anything: the hand still follows its pose the same way (reaching down to the cable, the
      // follow-through of a throw), so nothing jumps when it takes hold or lets go
      this.pull.set(0, 0, 0);
      this.carry(player);
      if (!this.handInit) { this.hand.copy(want); this.handV.set(0, 0, 0); this.handInit = true; }
      smoothDampV(this.hand, want, this.handV, CABLE.handSmooth, CABLE.handMaxSpeed, dt);
      this.handT.copy(this.hand);
    }

    // --- simulate
    const heldFar = this.held && CABLE.farInertia > 0;
    if (heldFar) {
      const sp = Math.hypot(player.vel.x, player.vel.z), t = Math.min(1, Math.max(0, (sp - 0.25) / 0.9));
      this.farK += ((1 - t * t * (3 - 2 * t)) - this.farK) * Math.min(1, dt * (sp > 0.25 ? 12 : 2.5)); // off quickly, back on gently
      this.farField(this.farK);
    } else this.farK = 0;
    if (this.selfOff > 0) this.selfOff -= dt;
    if (this.bodyOff > 0) this.bodyOff -= dt;
    const kin = this.kin.slice();
    if (this.held) {
      const hand = this.hand, pin = this.pinPt;
      kin.push({ i: this.g, x: pin.x, y: pin.y, z: pin.z });
      if (this.inI > this.g && this.inI < this.tail) kin.push({ i: this.inI, x: this.inPt.x, y: this.inPt.y, z: this.inPt.z, tether: false });
      if (this.tail < n) kin.push({ i: this.tail, x: this.tailTarget.x, y: this.tailTarget.y, z: this.tailTarget.z, tether: false });
      if (this.tail < n && this.grab > this.tail && this.grab < n) kin.push({ i: this.grab, x: this.grabPt.x, y: this.grabPt.y, z: this.grabPt.z, tether: false });
      // pass pins: every coiled pair goes to its place in the fist (a newly coiled one is brought there at 3 m/s:
      // that is the loop being gathered into the hand), then stays there
      const gLead = Math.round(Math.min(this.gFeed, this.windW) * 8);
      const ax = axis || _d.set(0, 0, 1);
      _b.crossVectors(ax, UP); if (_b.lengthSq() < 1e-6) _b.set(1, 0, 0); _b.normalize();
      _c.crossVectors(_b, ax);
      for (const P of this.pass) {
        // (while the loose end is still coming in, a loop is only taken into the fist once PASS_LEAD segments of
        // cable have come in past it: that is the cable hanging between the two hands. Taken any sooner, the piece
        // between the fist and the hand that feeds it would be shorter than the gap between the hands, and stretch.)
        // (while slack is wound in through the left hand, a loop is only taken into the right fist once enough cable
        // has come in behind it to span the gap between the hands: gLead particles. Taken sooner, the one segment
        // between the two hands was stretched to twice its length.)
        const on = !this.passing && P.i > this.g + 1 + gLead && (P.i + 1 + PASS_LEAD < this.tail || (this.tail >= n - 1 && P.i + 1 < n - 1));
        if (!on) { P.on = P.in = false; continue; }
        if (!P.on) {
          P.on = true; P.in = false; this.p(P.i, P.a); this.p(P.i + 1, P.b);
          P.sg = _dir.subVectors(P.b, P.a).dot(ax) < 0 ? -1 : 1; // which way round it lies in the fist: as it comes
        }
        _a.copy(hand).addScaledVector(_b, P.ox).addScaledVector(_c, P.oy);
        if (P.in) { P.a.copy(_a).addScaledVector(ax, -0.5 * rest * P.sg); P.b.copy(_a).addScaledVector(ax, 0.5 * rest * P.sg); }
        else {
          // brought to the fist at 1.6 m/s as a rigid pair (the two stay one spacing apart: nothing is squeezed or
          // stretched on the way), turning to lie along the grip as it arrives
          P.a.x += this.bodyDx; P.a.z += this.bodyDz; P.b.x += this.bodyDx; P.b.z += this.bodyDz;
          _m.addVectors(P.a, P.b).multiplyScalar(0.5);
          _dir.subVectors(P.b, P.a).normalize();
          _e.subVectors(_a, _m);
          const l = _e.length(), st = 1.6 * dt, k = l <= st ? 1 : st / l;
          _m.addScaledVector(_e, k);
          _dir.lerp(_e.copy(ax).multiplyScalar(P.sg), k).normalize();
          P.a.copy(_m).addScaledVector(_dir, -0.5 * rest); P.b.copy(_m).addScaledVector(_dir, 0.5 * rest);
          if (k === 1) P.in = true;
        }
        kin.push({ i: P.i, x: P.a.x, y: P.a.y, z: P.a.z, tether: false }, { i: P.i + 1, x: P.b.x, y: P.b.y, z: P.b.z, tether: false });
      }
    } else if (this.plugged) {
      // the plug goes into the socket (the last few cm at 4 m/s), then stays
      const S = level.socket.pos, T = this.plugTo;
      if (T) { _e.subVectors(S, T); const l = _e.length(), st = 4 * dt; if (l <= st) this.plugTo = null; else T.addScaledVector(_e, st / l); }
      const q = this.plugTo || S;
      kin.push({ i: n - 1, x: q.x, y: q.y, z: q.z });
    }
    sim.setKinematic(kin);
    sim.step(dt, { method: 'xpbd', substeps: CABLE.substeps, compliance: CABLE.compliance, bendCompliance: CABLE.bendCompliance,
      tethers: true, sweeps: CABLE.sweeps ?? 2, midpoints: true, sideDamp: this.held && this.tail < n ? this.sideDamp() : null, internalDamp: CABLE.internalDamp, groundDrag: CABLE.groundDrag,
      wScale: heldFar ? this.wScale : null, dragFar: heldFar ? this.far : null, extraDamp: this.held && (this.tail - this.g > 1 || this.grab > this.tail) ? this.coilDamp(dt) : null, gravity: CABLE.gravity, damping: CABLE.damping, friction: CABLE.friction, frictionObs: CABLE.frictionObs, self: false, selfSeg: CABLE.selfCollide && this.selfOff <= 0 ? 2 * CABLE.radius : 0, selfEvery: this.low ? 2 : 1 }, level);
    const sp = sim.speeds();
    if (!Number.isFinite(sp.max) || sp.max > 400) { this.resets = (this.resets || 0) + 1; this.lastBoom = { max: sp.max, g: this.g, tail: this.tail, held: this.held }; this.reset(); return; }

    // --- the end of the cable. Decided by geometry (slackTo): the cable's length against the shortest way it could
    // run from the generator to the hand round the corners it is touching. As the slack runs out, smoothly:
    //   1. the cable gets heavy (tension): you slow to a walk
    //   2. the arm gives: the hand trails back along the cable (give, up to giveMax), within its joint limits
    //   3. the body is slowed to a stop: its speed away from the cable may not be more than softStop x the slack
    //      left (this.soft), so it comes to rest against the end of the cable instead of running into it
    // Only if all of that is overrun (a corner newly caught, a shove) does the old hard stop act: the body is put
    // back and a wall (this.limit) goes up there.
    this.taut = false;
    const L = this.limit, S = this.soft;
    S.on = false; S.acc = 0;
    if (this.held) {
      const hand = this.handT; // (worked out for where the hand should be; the drawn hand follows it smoothly)
      const empty = this.g >= this.tail - 1; // nothing coiled to let out
      let over = 0;
      if (empty) {
        this.slack = this.slackTo(hand);
        // the way the cable runs off from the hand: toward the corner (or the generator) it goes to, but mostly
        // sideways (a taut cable comes up to the hand, it does not drag the hand to the floor). Eased: it changes
        // when the cable takes or leaves a corner.
        _c.subVectors(this.way, hand);
        _c.y = Math.max(_c.y, -0.3 * Math.hypot(_c.x, _c.z));
        if (_c.lengthSq() > 1e-8) {
          _c.normalize();
          if (this.pullDirOk) this.pullDir.lerp(_c, Math.min(1, dt * 8)).normalize(); else { this.pullDir.copy(_c); this.pullDirOk = true; }
        }
        over = CABLE.slackMin - this.slack;
        // (measured to where the hand's particle is really held: just after taking hold it is still on its way
        // to the hand, and measuring to the hand itself would read that gap as a caught cable and shove the body)
        const local = this.p(this.g - 1, _a).distanceTo(this.pinPt) - rest;
        if (local > 0.06) over = Math.max(over, local - 0.06); // (caught on something it is not wrapped round)
        over = Math.min(over, 0.1); // (a sudden change is taken up over a few frames)
        tension = THREE.MathUtils.clamp(1 - this.slack / 0.3, 0, 1) * 0.35; // (only over the last 0.3 m: before that the cable still lies slack, and nothing may hold you back)
        _d.set(-this.pullDir.x, 0, -this.pullDir.z);
        if (_d.lengthSq() > 1e-6) { S.on = true; S.n.copy(_d).normalize(); S.vmax = CABLE.softFree + Math.max(0, this.slack - CABLE.slackMin) * CABLE.softStop; }
        const gw = THREE.MathUtils.clamp((CABLE.giveFrom - this.slack) / CABLE.giveFrom, 0, 1);
        // give: how far the hand is held back along the cable. A little as the cable tightens (giveT, a pose).
        // Once it is taut the hand STAYS at the cable's end while the body's mass carries on: give grows by
        // exactly what the cable is short of (over), and comes back by exactly the slack that opens when the
        // body comes back. What is more than the pose is the stretch of the arm-and-torso spring (below).
        const giveT = this.giveT = gw * gw * (3 - 2 * gw) * CABLE.giveMax;
        if (over > 0.001) this.give = Math.min(this.give + (L.on ? over * 0.5 : over), 0.7);
        else if (this.give > giveT) this.give -= Math.min(this.give - giveT, Math.max(0, -over), 3 * dt);
        else this.give += (giveT - this.give) * Math.min(1, dt * 5);
        this.ended = this.slack < (this.ended ? 0.3 : 0.14);
      } else {
        this.slack = 99; this.pullDirOk = false; this.ended = false;
        this.give *= Math.exp(-6 * dt);
        // (with cable still in the coil there is only a light pull, as the last slack goes and it starts to unwind)
        tension = THREE.MathUtils.clamp(1 - this.slackOut / 0.5, 0, 1) * 0.25;
      }
      // where the cable would have the hand, and where the arm can put it
      _a.copy(want).addScaledVector(this.pullDir, this.give);
      hand.copy(_a);
      constrain?.(hand);
      this.pull.subVectors(hand, want);
      if (over > 0.001) {
        this.taut = true;
        _d.subVectors(_a, hand).setY(0);                      // what the arm could not give has to come from the body
        this.give = Math.max(0, this.pull.dot(this.pullDir));
        const push = Math.min(_d.length(), CABLE.pushSpeed * dt); // (at a limited speed: never a jump)
        if (push > 1e-4) {
          _d.normalize();
          player.pos.addScaledVector(_d, push);
          shoulder.addScaledVector(_d, push);
          hand.addScaledVector(_d, push);
          this.hand.addScaledVector(_d, push); this.bodyPrev.copy(player.pos); // (the drawn hand goes with the body)
          this.blocked = push;
          L.on = true; L.n.copy(_d).negate(); L.p0.copy(player.pos);
          const vOut = player.vel.x * L.n.x + player.vel.z * L.n.z; // speed away from the cable
          if (vOut > 0) { player.vel.x -= L.n.x * vOut; player.vel.z -= L.n.z * vOut; }
        }
        tension = Math.min(1, 0.5 + (hand.distanceTo(shoulder) / CABLE.armReach) * 0.5);
      } else if (L.on) tension = Math.max(tension, 0.6);
      // The body has mass. With the hand held at the cable's end, the arm and the torso are a spring between it
      // and the body: stretched by x, it pulls the body back with an acceleration tugW^2 x (stiffer the further
      // it is stretched: an arm does not get longer), damped while the body still moves away. player.move adds
      // it to the body's velocity, where the legs can only push so hard against it. So you walk INTO the end of
      // the cable: the hand stops, the body goes on a hand's width, is pulled back and settles; pushing on
      // holds it stretched, and letting go lets the cable pull you back.
      if (empty && S.on) {
        const x = this.tugStretch = Math.max(0, this.give - this.giveT);
        if (x > 0.002) {
          const vOut = player.vel.x * S.n.x + player.vel.z * S.n.z, w = CABLE.tugW, k = x / CABLE.tugX;
          S.acc = Math.max(0, w * w * x * (1 + k * k) + 2 * CABLE.tugZ * w * vOut);
          tension = Math.max(tension, Math.min(1, 0.45 + (x / 0.2) * 0.55));
        }
      } else this.tugStretch = 0;
      if (L.on) {
        const back = (player.pos.x - L.p0.x) * L.n.x + (player.pos.z - L.p0.z) * L.n.z;
        if (back < -0.12 || !empty || this.slack > CABLE.slackMin + 0.15) L.on = false;
      }
    } else { L.on = false; this.give = 0; this.ended = false; this.pullDirOk = false; }
    this.tension += (tension - this.tension) * Math.min(1, dt * 10);
    // The rhythm of the hands. While the loose end is being taken in, the hands ARE what brings it in (see update),
    // at strokeHz, slower when the cable resists. Winding in slack from the generator's side keeps going for a
    // moment after the last bit, so a slow wind is not a stutter of single pulls.
    const reeling = this.held && this.tail < n && this.reelOn, turning = reeling && this.engaged;
    this.windHold = wound ? 0 : this.windHold + dt;
    const winding = reeling || (this.held && this.tail === n && this.windV > 0.25);
    this.windW += ((winding ? 1 : 0) - this.windW) * Math.min(1, dt * (winding ? 7 : 5));
    // where the cable comes in from, for the hand that reaches for it: the direction to a point 0.8 m down the
    // incoming cable, low-passed (that point is a simulated thing: it swings)
    if (this.held) {
      this.feed(0.8, _a).sub(this.hand);
      if (_a.lengthSq() > 1e-6) { _a.normalize(); if (this.windW < 0.03 || !this.feedDirOk) { this.feedDir.copy(_a); this.feedDirOk = true; } else this.feedDir.lerp(_a, Math.min(1, dt * 4)).normalize(); }
    } else this.feedDirOk = false;
    // (when it stops, a gather in progress is finished, so the hand comes to rest at the coil hand; an out-stroke is
    // not started)
    const wu = this.windPhase - Math.floor(this.windPhase);
    // (while the cable is only being pulled through, not coiled, the pulls are a little quicker)
    const rateWant = reeling ? (turning ? CABLE.strokeHz * (this.passing ? 1.3 : 1) * this.reelEase : 0) : winding ? CABLE.windHz
      : this.windW > 0.02 && wu > 0.02 && wu < GATHER ? Math.min(CABLE.windHz, 0.3 + 4 * (GATHER - wu)) : 0;
    this.windRate += (rateWant - this.windRate) * Math.min(1, dt * 6);
    this.windPhase += this.windRate * dt;
  }

  // meshes: the whole cable is one tube through all its particles, coil included
  draw() {
    const { sim, n, rest } = this;
    this.mesh.update(sim.pos, n, rest, CABLE.radius, 1.2);
    // the plug: on the last particle, pointing along the last segment
    this.p(n - 1, _a); this.p(n - 2, _b);
    this.plug.position.copy(_a);
    if (this.plugged && !this.plugTo) this.plug.lookAt(_c.copy(_a).addScaledVector(this.level.socket.normal, -1));
    else this.plug.lookAt(_c.subVectors(_a, _b).add(_a));
  }
}
