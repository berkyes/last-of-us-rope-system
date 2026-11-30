// Rope simulation: a chain of particles joined by distance constraints (or springs), with three solvers to
// compare side by side. They share one skeleton per substep:
//   1. predict   prev = pos; v += a·h; pos += v·h       (a = gravity, plus spring forces for mass-spring)
//   2. correct   constraints / collisions move pos       (XPBD, PBD) — mass-spring only collides
//   3. velocity  v = (pos - prev) / h
//
//  * xpbd   — Extended Position-Based Dynamics (Macklin, Müller, Chentanez 2016) with the "small steps" scheme
//             (Macklin et al. 2019): many substeps, one constraint pass each. Stiffness is a compliance (m/N),
//             so it does not depend on the step count.
//  * pbd    — classic Jakobsen / Müller PBD with Verlet integration: one step per frame, the constraints relaxed
//             N times. Stiffness depends on the iteration count, and heavy loads make the rope stretch.
//  * spring — mass-spring with semi-implicit (symplectic) Euler. Needs tiny steps: springs too stiff for the step
//             size blow up (the HUD reports it and the rope resets).
//
// Bending is a unilateral distance constraint between particles i and i+2 (it resists folding, never stretching).
// Collisions: ground plane (y = 0), one kinematic obstacle (signed distance function from main.js) and the rope
// against itself (spatial hash, Müller's dense table). Friction is position-based Coulomb friction.

// The closest points of two segments, P(s) = p + u s and Q(t) = q + v t with s, t in 0..1 (Ericson, Real-Time
// Collision Detection, 5.1.9). Returns their distance squared; out[0] = s, out[1] = t.
const _st = [0, 0], _st2 = [0, 0];
export function closestSegSeg(px, py, pz, ux, uy, uz, qx, qy, qz, vx, vy, vz, out) {
  const wx = px - qx, wy = py - qy, wz = pz - qz;
  const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz;
  const uv = ux * vx + uy * vy + uz * vz, uw = ux * wx + uy * wy + uz * wz, vw = vx * wx + vy * wy + vz * wz;
  let s, t;
  if (vv < 1e-12) { t = 0; s = uu > 1e-12 ? Math.max(0, Math.min(1, -uw / uu)) : 0; }
  else if (uu < 1e-12) { s = 0; t = Math.max(0, Math.min(1, vw / vv)); }
  else {
    const den = uu * vv - uv * uv;
    s = den > 1e-12 ? Math.max(0, Math.min(1, (uv * vw - uw * vv) / den)) : 0;
    t = (uv * s + vw) / vv;
    if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -uw / uu)); } else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (uv - uw) / uu)); }
  }
  out[0] = s; out[1] = t;
  const dx = wx + ux * s - vx * t, dy = wy + uy * s - vy * t, dz = wz + uz * s - vz * t;
  return dx * dx + dy * dy + dz * dz;
}

export class RopeSim {
  init(points, rest, invMass, radius) {
    const n = points.length;
    this.n = n;
    this.rest = rest;
    this.pos = new Float32Array(3 * n);
    this.prev = new Float32Array(3 * n);
    this.vel = new Float32Array(3 * n);
    this.acc = new Float32Array(3 * n);
    this.wBase = new Float32Array(n).fill(invMass); // inverse masses (kinematic particles get w = 0 per frame)
    this.w = new Float32Array(n);
    this.rad = new Float32Array(n).fill(radius);    // collision radius per particle (the end ball is bigger)
    this.radius = radius;                             // rope radius (self collision)
    for (let i = 0; i < n; i++) { const p = points[i]; this.pos[3 * i] = p[0]; this.pos[3 * i + 1] = p[1]; this.pos[3 * i + 2] = p[2]; }
    this.prev.set(this.pos);
    // kinematic particles (pins, the grabbed one): moved along a straight line from their position at the start of
    // the frame to the target over the substeps, so a fast drag is smooth and the rope gets the drag velocity
    this.kin = [];
    this.kFrom = new Float32Array(3 * n);
    // spatial hash for self collision
    this.tableSize = 2 * n;
    this.cellStart = new Int32Array(this.tableSize + 1);
    this.cellEntry = new Int32Array(n);
    this.lastSubsteps = 1;
  }

  // targets = [{ i, x, y, z }] for this frame
  setKinematic(targets) { this.kin = targets; }

  step(dt, P, obstacle) {
    const { n, pos, prev, vel, w, wBase, acc, kin, kFrom } = this;
    w.set(wBase);
    // wScale: per-particle factor on the inverse mass (<= 1 = heavier for the constraint solver only: gravity is
    // unchanged). See cable.js: cable resting on the floor far from the hand is harder to set in motion.
    if (P.wScale) for (let i = 0; i < n; i++) w[i] *= P.wScale[i];
    for (const k of kin) {
      w[k.i] = 0;
      kFrom[3 * k.i] = pos[3 * k.i]; kFrom[3 * k.i + 1] = pos[3 * k.i + 1]; kFrom[3 * k.i + 2] = pos[3 * k.i + 2];
    }
    const method = P.method;
    const S = method === 'pbd' ? 1 : Math.max(1, Math.round(P.substeps));
    this.lastSubsteps = S;
    this.selfHits = 0;
    const h = dt / S;
    const damp = Math.exp(-P.damping * h);
    const gy = -P.gravity * h;
    const spring = method === 'spring';
    // sideDamp { from, to, k }: for those particles, the part of the velocity that is ACROSS the rope's own line
    // (horizontally) is damped at rate k. Motion along the rope, and falling, are left alone. It takes the whip
    // out of a loose end that is being pulled in, as dragging over a floor and through the air does.
    const sd = P.sideDamp || null, sdK = sd ? 1 - Math.exp(-sd.k * h) : 0;
    const ex = P.extraDamp || null, exH = ex ? Math.exp(-ex.kh * h) : 1, exV = ex ? Math.exp(-ex.kv * h) : 1;
    const selfMin = 2 * this.radius;
    const pbdK = method === 'pbd' ? 1 - Math.pow(1 - Math.min(P.stiffness, 1), 1 / Math.max(1, P.iters)) : 0;
    const pbdKb = method === 'pbd' ? 1 - Math.pow(1 - Math.min(P.bendStiffness, 1), 1 / Math.max(1, P.iters)) : 0;

    // internal damping: every particle's velocity is drawn toward the mean of its two neighbours' (rate 1/s). That
    // takes energy out of waves running along the rope (the shorter the wave, the faster), so a shake fades with
    // the distance it travels, while the rope moving as a whole loses nothing.
    const kInt = !spring && P.internalDamp ? 1 - Math.exp(-P.internalDamp * h) : 0;
    // ground drag: a particle lying on the floor loses its speed at this rate (1/s), more where dragFar says
    const kG = P.groundDrag || 0, far = P.dragFar || null, rad = this.rad;
    for (let s = 0; s < S; s++) {
      // 1. predict
      if (spring) this.springForces(P);
      if (kInt > 0) {
        for (let i = 1, i3 = 3; i < n - 1; i++, i3 += 3) {
          acc[i3] = (vel[i3 - 3] + vel[i3 + 3]) * 0.5 - vel[i3]; acc[i3 + 1] = (vel[i3 - 2] + vel[i3 + 4]) * 0.5 - vel[i3 + 1]; acc[i3 + 2] = (vel[i3 - 1] + vel[i3 + 5]) * 0.5 - vel[i3 + 2];
        }
        for (let i = 1, i3 = 3; i < n - 1; i++, i3 += 3) { if (w[i] === 0) continue; vel[i3] += acc[i3] * kInt; vel[i3 + 1] += acc[i3 + 1] * kInt; vel[i3 + 2] += acc[i3 + 2] * kInt; }
      }
      for (let i = 0, i3 = 0; i < n; i++, i3 += 3) {
        prev[i3] = pos[i3]; prev[i3 + 1] = pos[i3 + 1]; prev[i3 + 2] = pos[i3 + 2];
        if (w[i] === 0) continue;
        let vx = vel[i3], vy = vel[i3 + 1] + gy, vz = vel[i3 + 2];
        if (spring) { vx += acc[i3] * h; vy += acc[i3 + 1] * h; vz += acc[i3 + 2] * h; }
        vx *= damp; vy *= damp; vz *= damp;
        if (sd && i >= sd.from && i < sd.to) {
          const a3 = i > 0 ? i3 - 3 : i3, b3 = i < n - 1 ? i3 + 3 : i3;
          let tx = pos[b3] - pos[a3], ty = pos[b3 + 1] - pos[a3 + 1], tz = pos[b3 + 2] - pos[a3 + 2];
          const tl = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
          tx /= tl; ty /= tl; tz /= tl;
          const al = vx * tx + vy * ty + vz * tz;
          vx -= (vx - al * tx) * sdK; vz -= (vz - al * tz) * sdK;
        }
        if (kG > 0 && pos[i3 + 1] <= rad[i] + 0.004) { const e = Math.exp(-kG * (far ? 1 + far[i] : 1) * h); vx *= e; vz *= e; }
        // extra damping for a range of particles, of their motion RELATIVE to a reference velocity (a coil held in
        // a hand: the loops rub on each other, so they follow the hand but do not keep swinging)
        if (ex && i >= ex.from && i < ex.to) {
          vx = ex.vx + (vx - ex.vx) * exH; vz = ex.vz + (vz - ex.vz) * exH; vy = ex.vy + (vy - ex.vy) * exV;
        }
        vel[i3] = vx; vel[i3 + 1] = vy; vel[i3 + 2] = vz;
        pos[i3] += vx * h; pos[i3 + 1] += vy * h; pos[i3 + 2] += vz * h;
      }
      const t = (s + 1) / S;
      for (const k of kin) {
        const i3 = 3 * k.i;
        pos[i3] = kFrom[i3] + (k.x - kFrom[i3]) * t;
        pos[i3 + 1] = kFrom[i3 + 1] + (k.y - kFrom[i3 + 1]) * t;
        pos[i3 + 2] = kFrom[i3 + 2] + (k.z - kFrom[i3 + 2]) * t;
      }

      // 2. correct
      if (method === 'xpbd') {
        const rev = 0; // always sweep from the first particle (alternating per substep made the particle next to a pin jitter)
        this.solveDist(1, this.rest, P.compliance / (h * h), 1, rev);
        // sweeps 2: a second pass the other way, so a pull at the LAST particle (a hand) travels the whole rope in one
        // substep instead of one particle per substep (a pull at the first particle already does)
        if (P.sweeps === 2) this.solveDist(1, this.rest, P.compliance / (h * h), 1, 1);
        // (bendSoft: a range of particles that bends more easily: a coil held in a hand hangs limp)
        this.soft = ex && ex.bend ? ex : null; this.softA = this.soft ? ex.bend / (h * h) : 0;
        if (P.bendCompliance < 1e3) this.solveDist(2, 2 * this.rest, P.bendCompliance / (h * h), 1, rev);
        this.soft = null;
        if (P.tethers) this.solveTethers();
        if (P.self) this.selfCollide(selfMin);
        if (P.selfSeg && s % (P.selfEvery || 1) === 0) this.selfCollideSeg(P.selfSeg);
        this.collide(P, obstacle);
        if (P.midpoints && obstacle) this.collideMid(obstacle);
        if (obstacle?.walls && !this.noWalls) this.collideWalls(obstacle.walls);
        this.prepCaps(obstacle?.capsules, (s + 1) / S);
        this.collideCaps();
        if (this.capDeep > (this.capDeepMax || 0)) { this.capDeepMax = this.capDeep; this.capDeepWho = this.capWho; this.capDeepAt = this.capAt; }
      } else if (method === 'pbd') {
        const it = Math.max(1, Math.round(P.iters));
        for (let k = 0; k < it; k++) {
          this.solveDist(1, this.rest, 0, pbdK, k & 1);
          if (pbdKb > 0) this.solveDist(2, 2 * this.rest, 0, pbdKb, k & 1);
          if (P.self && (k & 3) === 0) this.selfCollide(selfMin);
          this.collide(P, obstacle);
        }
      } else {
        if (P.self) this.selfCollide(selfMin);
        this.collide(P, obstacle);
      }

      // 3. velocity from the corrected positions
      const ih = 1 / h;
      for (let i = 0, i3 = 0; i < n; i++, i3 += 3) {
        if (w[i] === 0) continue;
        vel[i3] = (pos[i3] - prev[i3]) * ih; vel[i3 + 1] = (pos[i3 + 1] - prev[i3 + 1]) * ih; vel[i3 + 2] = (pos[i3 + 2] - prev[i3 + 2]) * ih;
      }
    }
    // kinematic particles carry the drag velocity, so a released rope is thrown
    const idt = 1 / dt;
    for (const k of kin) {
      const i3 = 3 * k.i;
      vel[i3] = (pos[i3] - kFrom[i3]) * idt; vel[i3 + 1] = (pos[i3 + 1] - kFrom[i3 + 1]) * idt; vel[i3 + 2] = (pos[i3 + 2] - kFrom[i3 + 2]) * idt;
    }
  }

  // distance constraints between i and i + stride. alpha = compliance / h² (XPBD; 0 = rigid), k = PBD stiffness.
  // stride 2 is the bending constraint: unilateral, it only pushes when the pair is closer than its rest distance.
  solveDist(stride, rest, alpha, k, reverse) {
    const { pos, w } = this, m = this.n - stride;
    for (let c = 0; c < m; c++) {
      const a = reverse ? m - 1 - c : c, b = a + stride;
      const wa = w[a], wb = w[b], ws = wa + wb;
      if (ws === 0) continue;
      const a3 = 3 * a, b3 = 3 * b;
      const dx = pos[b3] - pos[a3], dy = pos[b3 + 1] - pos[a3 + 1], dz = pos[b3 + 2] - pos[a3 + 2];
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 1e-9) continue;
      const C = len - rest;
      if (stride === 2 && C > 0) continue;
      // (a held particle in the middle is a hinge: a rope bends freely where a hand holds it. Without this the
      // particles on both sides of a fist are pushed apart to keep the rope 'straight' through it.)
      if (stride === 2 && w[a + 1] === 0) continue;
      const al = stride === 2 && this.soft && a >= this.soft.from - 1 && a < this.soft.to ? this.softA : alpha;
      const s = (-C / (ws + al)) * k / len;
      pos[a3] -= dx * s * wa; pos[a3 + 1] -= dy * s * wa; pos[a3 + 2] -= dz * s * wa;
      pos[b3] += dx * s * wb; pos[b3 + 1] += dy * s * wb; pos[b3 + 2] += dz * s * wb;
    }
  }

  // long-range attachments (Kim, Chentanez, Müller 2012): no particle may be further from a pinned particle than
  // its rest length along the rope. Unilateral and one-sided (only the free particle moves), so a heavy end weight
  // cannot stretch a light chain, which a single constraint pass per substep otherwise can't prevent.
  solveTethers() {
    const { pos, w, n, kin, rest } = this;
    for (const k of kin) {
      if (k.tether === false) continue;
      const p3 = 3 * k.i, px = pos[p3], py = pos[p3 + 1], pz = pos[p3 + 2];
      for (let i = 0; i < n; i++) {
        if (w[i] === 0) continue;
        const i3 = 3 * i, max = Math.abs(i - k.i) * rest;
        const dx = pos[i3] - px, dy = pos[i3 + 1] - py, dz = pos[i3 + 2] - pz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 <= max * max) continue;
        const s = max / Math.sqrt(d2);
        pos[i3] = px + dx * s; pos[i3 + 1] = py + dy * s; pos[i3 + 2] = pz + dz * s;
      }
    }
  }

  // mass-spring forces (as accelerations): stretch springs + damping along the spring, unilateral bend springs
  springForces(P) {
    const { pos, vel, w, acc, n } = this;
    acc.fill(0);
    const add = (a, b, rest, ks, kd, unilateral) => {
      const a3 = 3 * a, b3 = 3 * b;
      const dx = pos[b3] - pos[a3], dy = pos[b3 + 1] - pos[a3 + 1], dz = pos[b3 + 2] - pos[a3 + 2];
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 1e-9) return;
      const C = len - rest;
      if (unilateral && C > 0) return;
      const ux = dx / len, uy = dy / len, uz = dz / len;
      const dv = (vel[b3] - vel[a3]) * ux + (vel[b3 + 1] - vel[a3 + 1]) * uy + (vel[b3 + 2] - vel[a3 + 2]) * uz;
      const f = ks * C + kd * dv;
      const fa = f * w[a], fb = f * w[b];
      acc[a3] += ux * fa; acc[a3 + 1] += uy * fa; acc[a3 + 2] += uz * fa;
      acc[b3] -= ux * fb; acc[b3 + 1] -= uy * fb; acc[b3 + 2] -= uz * fb;
    };
    for (let i = 0; i < n - 1; i++) add(i, i + 1, this.rest, P.k, P.kd, false);
    if (P.kb > 0) for (let i = 0; i < n - 2; i++) add(i, i + 2, 2 * this.rest, P.kb, 0, true);
  }

  // ground + obstacle, with Coulomb friction: the sliding displacement this substep is cancelled up to
  // friction × penetration depth (static friction when it is smaller, kinetic otherwise)
  collide(P, obstacle) {
    const { pos, prev, w, rad, n } = this;
    const mu = P.friction, muObs = P.frictionObs ?? mu; // (a rope over a rail multiplies friction: obstacles get less)
    const nrm = this._n || (this._n = [0, 0, 0]);
    for (let i = 0, i3 = 0; i < n; i++, i3 += 3) {
      if (w[i] === 0) continue;
      const r = rad[i];
      const pen = r - pos[i3 + 1];
      if (pen > 0) { pos[i3 + 1] = r; this.friction(i3, 0, 1, 0, pen, mu); }
      if (obstacle) {
        const d = obstacle.sdf(pos[i3], pos[i3 + 1], pos[i3 + 2], nrm);
        if (d < r) {
          const depth = r - d;
          pos[i3] += nrm[0] * depth; pos[i3 + 1] += nrm[1] * depth; pos[i3 + 2] += nrm[2] * depth;
          this.friction(i3, nrm[0], nrm[1], nrm[2], depth, muObs);
        }
      }
      // (moving capsules, a character's body: see collideCaps)
    }
  }

  // --- moving capsules: a character's body, built from primitive shapes (see game/main.js) ---
  // prepCaps: where each capsule is in this substep. A capsule that gives its place in the last step (pax..pbz) is
  // moved from there to where it is now over the substeps of the frame (f: 0..1), so a limb that moves 7 cm in a
  // frame goes 5 mm at a time and cannot jump over the rope. Also the box round all of them, for a quick reject.
  prepCaps(caps, f) {
    let m = 0;
    if (caps && caps.length) {
      if (!this.capBuf || this.capBuf.length < caps.length * 8) this.capBuf = new Float32Array(caps.length * 8);
      const C = this.capBuf;
      let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
      for (let c = 0; c < caps.length; c++) {
        const k = caps[c];
        if (k.off) continue;
        const o = m * 8, g = k.pax !== undefined ? f : 1, r = k.r;
        (this.capIdx || (this.capIdx = []))[m] = c;
        const ax = g < 1 ? k.pax + (k.ax - k.pax) * g : k.ax, ay = g < 1 ? k.pay + (k.ay - k.pay) * g : k.ay, az = g < 1 ? k.paz + (k.az - k.paz) * g : k.az;
        const bx = g < 1 ? k.pbx + (k.bx - k.pbx) * g : k.bx, by = g < 1 ? k.pby + (k.by - k.pby) * g : k.by, bz = g < 1 ? k.pbz + (k.bz - k.pbz) * g : k.bz;
        C[o] = ax; C[o + 1] = ay; C[o + 2] = az; C[o + 3] = bx; C[o + 4] = by; C[o + 5] = bz; C[o + 6] = r; C[o + 7] = k.minY || 0;
        x0 = Math.min(x0, ax - r, bx - r); y0 = Math.min(y0, ay - r, by - r); z0 = Math.min(z0, az - r, bz - r);
        x1 = Math.max(x1, ax + r, bx + r); y1 = Math.max(y1, ay + r, by + r); z1 = Math.max(z1, az + r, bz + r);
        m++;
      }
      const B = this.capBox || (this.capBox = [0, 0, 0, 0, 0, 0]);
      B[0] = x0; B[1] = y0; B[2] = z0; B[3] = x1; B[4] = y1; B[5] = z1;
    }
    this.capN = m;
  }

  // collideCaps: every SEGMENT of the rope against every capsule (the closest points of the two segments).
  // Particles alone are not enough: they are 10 cm apart and a forearm is 9 cm thick, so the rope would straddle
  // it. The rope is put outside, whole (the old 4 mm a substep lost against a taut rope's tension: it went
  // straight through the body), and inelastically: its start-of-step position goes with it and what speed it had
  // INTO the capsule is taken away. So it rests against the body and is carried along, and does not bounce off.
  // capHit[i]: particle i was touching a capsule in the last substep. capDeep: the deepest it was found (m).
  collideCaps() {
    const { pos, prev, w, rad, n } = this;
    const hit = this.capHit && this.capHit.length === n ? this.capHit : (this.capHit = new Uint8Array(n));
    hit.fill(0); this.capDeep = 0;
    const m = this.capN;
    if (!m) return;
    const C = this.capBuf, B = this.capBox, pad = this.rest + 0.05, st = _st;
    if (this.capY0 === undefined) { this.capY0 = 1.01; this.capY1 = 1.03; } // (the stretch at which the body starts to give way, and gives way wholly)
    const x0 = B[0] - pad, y0 = B[1] - pad, z0 = B[2] - pad, x1 = B[3] + pad, y1 = B[4] + pad, z1 = B[5] + pad;
    for (let i = 0, a = 0; i < n - 1; i++, a += 3) {
      const wa = w[i], wb = w[i + 1];
      if (wa === 0 && wb === 0) continue;
      if (pos[a] < x0 || pos[a] > x1 || pos[a + 1] < y0 || pos[a + 1] > y1 || pos[a + 2] < z0 || pos[a + 2] > z1) continue;
      const b = a + 3, rr = Math.min(rad[i], rad[i + 1]);
      for (let c = 0, o = 0; c < m; c++, o += 8) {
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
        const vx = C[o + 3] - C[o], vy = C[o + 4] - C[o + 1], vz = C[o + 5] - C[o + 2];
        const R = C[o + 6] + rr;
        // (a segment with one end held in a hand: only its free end counts, as a ball. The held end is where the
        // hand puts it, and levering the free end round it to get the middle out throws the rope about.)
        let d2;
        if (wa === 0) { d2 = closestSegSeg(pos[b], pos[b + 1], pos[b + 2], 0, 0, 0, C[o], C[o + 1], C[o + 2], vx, vy, vz, st); st[0] = 1; }
        else if (wb === 0) { d2 = closestSegSeg(pos[a], pos[a + 1], pos[a + 2], 0, 0, 0, C[o], C[o + 1], C[o + 2], vx, vy, vz, st); st[0] = 0; }
        else d2 = closestSegSeg(pos[a], pos[a + 1], pos[a + 2], ux, uy, uz, C[o], C[o + 1], C[o + 2], vx, vy, vz, st);
        if (d2 >= R * R) continue;
        const sg = st[0], t = st[1];
        if (C[o + 7] && pos[a + 1] + uy * sg < C[o + 7]) continue; // (legs: a rope lying on the floor is stepped over)
        let nx = pos[a] + ux * sg - C[o] - vx * t, ny = pos[a + 1] + uy * sg - C[o + 1] - vy * t, nz = pos[a + 2] + uz * sg - C[o + 2] - vz * t, d = Math.sqrt(d2);
        if (d < 1e-5) { // (right on the axis: out sideways, across both)
          nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx; d = Math.hypot(nx, ny, nz);
          if (d < 1e-9) continue;
          nx /= d; ny /= d; nz /= d; d = 0;
        } else { nx /= d; ny /= d; nz /= d; }
        let depth = R - d;
        // Was it outside when this substep began? Then this is a contact, and it is put back outside whole. If it
        // was already well inside (a cable lifted from the floor between the legs, a coil let go at the hand, an
        // arm that has just let go of the cable), it drifts out at 6 mm a substep instead: put out at once it is
        // snapped back by its own length and thrown.
        if (depth > 0.03) {
          const wasD2 = wa === 0 ? closestSegSeg(prev[b], prev[b + 1], prev[b + 2], 0, 0, 0, C[o], C[o + 1], C[o + 2], vx, vy, vz, _st2)
            : wb === 0 ? closestSegSeg(prev[a], prev[a + 1], prev[a + 2], 0, 0, 0, C[o], C[o + 1], C[o + 2], vx, vy, vz, _st2)
            : closestSegSeg(prev[a], prev[a + 1], prev[a + 2], prev[b] - prev[a], prev[b + 1] - prev[a + 1], prev[b + 2] - prev[a + 2], C[o], C[o + 1], C[o + 2], vx, vy, vz, _st2);
          if (wasD2 < (R - 0.03) * (R - 0.03)) depth = 0.006;
        }
        if (R - d > this.capDeep) { this.capDeep = R - d; this.capWho = this.capIdx[c]; this.capAt = i; }
        // The body gives way to a cable that is being forced: if the cable here is stretched (it is caught behind a
        // leg while the hands go on pulling it in, say), the push fades out, from 1 % of stretch to none at 3 % (capY0, capY1).
        // The cable then slips through instead of being stretched until it snaps round the limb.
        {
          let e = Math.sqrt(ux * ux + uy * uy + uz * uz);
          if (i > 0) e = Math.max(e, Math.hypot(pos[a] - pos[a - 3], pos[a + 1] - pos[a - 2], pos[a + 2] - pos[a - 1]));
          if (i < n - 2) e = Math.max(e, Math.hypot(pos[b + 3] - pos[b], pos[b + 4] - pos[b + 1], pos[b + 5] - pos[b + 2]));
          const y = 1 - (e / this.rest - this.capY0) / (this.capY1 - this.capY0);
          if (y <= 0) continue;
          if (y < 1) depth *= y;
        }
        // (the point at sg has to come out by depth: shared between the two ends by where it is and their masses)
        const ka = (1 - sg) * wa, kb = sg * wb, den = (1 - sg) * ka + sg * kb;
        if (den < 1e-9) continue;
        const ma = Math.min(1.5, ka / den) * depth, mb = Math.min(1.5, kb / den) * depth;
        if (ma > 0) { this.capOut(a, nx, ny, nz, ma, rad[i]); hit[i] = 1; }
        if (mb > 0) { this.capOut(b, nx, ny, nz, mb, rad[i + 1]); hit[i + 1] = 1; }
      }
    }
  }

  capOut(i3, nx, ny, nz, m, r) {
    const { pos, prev } = this;
    // (never into the floor: the part of the push that would take it below is left out, for both positions alike.
    // Clamping only the new one read as a jump upward of the whole push: 40 m/s for one substep.)
    const dy = pos[i3 + 1] + ny * m < r ? Math.max(0, r - pos[i3 + 1]) : ny * m;
    pos[i3] += nx * m; pos[i3 + 1] += dy; pos[i3 + 2] += nz * m;
    prev[i3] += nx * m; prev[i3 + 1] += dy; prev[i3 + 2] += nz * m;
    const vn = (pos[i3] - prev[i3]) * nx + (pos[i3 + 1] - prev[i3 + 1]) * ny + (pos[i3 + 2] - prev[i3 + 2]) * nz;
    if (vn < 0) { prev[i3] += nx * vn; prev[i3 + 1] += ny * vn; prev[i3 + 2] += nz * vn; }
  }

  // --- thin walls (the fences) the rope may only cross OVER THE TOP. For every segment whose two ends are on
  // different sides of a wall's plane, where it crosses the plane must be above the wall (top + the rope's radius).
  // If it is lower, the segment is lifted there, its ends sharing the lift by where the crossing is and their masses.
  // Particles alone cannot keep this: the wall's box pushes a particle out to its NEAREST side, so a taut rope over
  // the top, pressed a little into it, was pushed out sideways a step lower each time, and sawed down through the
  // fence. This keeps it on top, and lifts a rope that has got inside back up over the top.
  // A crossing only a little low is put right at once (it is a contact); one well below the top (the rope is right
  // inside) is lifted 1 cm a substep, inelastically, so it climbs back out instead of being thrown out.
  collideWalls(walls) {
    if (!walls || !walls.length) return;
    const { pos, prev, w, rad, n } = this;
    for (const W of walls) {
      const ax = W.axis === 'z' ? 2 : 0, bx = W.axis === 'z' ? 0 : 2; // (the plane's normal, and the way along it)
      for (let i = 0, a = 0; i < n - 1; i++, a += 3) {
        const b = a + 3, wa = w[i], wb = w[i + 1];
        if (wa === 0 && wb === 0) continue;
        const da = pos[a + ax] - W.at, db = pos[b + ax] - W.at;
        if ((da > 0) === (db > 0) || da === db) continue;
        const t = da / (da - db), along = pos[a + bx] + (pos[b + bx] - pos[a + bx]) * t;
        if (along < W.from + 0.06 || along > W.to - 0.06) continue; // (round its end: not this wall)
        const r = Math.min(rad[i], rad[i + 1]), want = W.top + r;
        const y = pos[a + 1] + (pos[b + 1] - pos[a + 1]) * t;
        if (y >= want) continue;
        const need = want - y, dy = need > 0.05 ? 0.01 : need;
        this.wallHits = (this.wallHits || 0) + 1; if (need > (this.wallDeep || 0)) this.wallDeep = need;
        const ka = (1 - t) * wa, kb = t * wb, den = (1 - t) * ka + t * kb;
        if (den < 1e-9) continue;
        const ma = Math.min(3, ka / den) * dy, mb = Math.min(3, kb / den) * dy;
        if (ma > 0) { pos[a + 1] += ma; prev[a + 1] += ma; }
        if (mb > 0) { pos[b + 1] += mb; prev[b + 1] += mb; }
      }
    }
  }

  // Segments collide too (their midpoints): with particles only, the stretch of rope between two of them cuts
  // through a box's corner. Both ends are moved so the midpoint comes out.
  collideMid(obstacle) {
    const { pos, w, rad, n } = this, nrm = this._n || (this._n = [0, 0, 0]);
    for (let i = 0, a = 0; i < n - 1; i++, a += 3) {
      const wa = w[i], wb = w[i + 1], ws = wa + wb;
      if (ws === 0) continue;
      const b = a + 3, mx = (pos[a] + pos[b]) / 2, my = (pos[a + 1] + pos[b + 1]) / 2, mz = (pos[a + 2] + pos[b + 2]) / 2;
      const r = Math.min(rad[i], rad[i + 1]), d = obstacle.sdf(mx, my, mz, nrm);
      if (d >= r) continue;
      const ka = ((r - d) * 2 * wa) / ws, kb = ((r - d) * 2 * wb) / ws;
      pos[a] += nrm[0] * ka; pos[a + 1] += nrm[1] * ka; pos[a + 2] += nrm[2] * ka;
      pos[b] += nrm[0] * kb; pos[b + 1] += nrm[1] * kb; pos[b + 2] += nrm[2] * kb;
    }
  }

  friction(i3, nx, ny, nz, depth, mu) {
    const { pos, prev } = this;
    const dx = pos[i3] - prev[i3], dy = pos[i3 + 1] - prev[i3 + 1], dz = pos[i3 + 2] - prev[i3 + 2];
    const dn = dx * nx + dy * ny + dz * nz;
    const tx = dx - nx * dn, ty = dy - ny * dn, tz = dz - nz * dn;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (tl < 1e-12) return;
    const f = tl <= mu * depth ? 1 : (mu * depth) / tl;
    pos[i3] -= tx * f; pos[i3 + 1] -= ty * f; pos[i3 + 2] -= tz * f;
  }

  // the rope against itself: particles further apart along the rope than ~minD are pushed to at least minD apart
  selfCollide(minD) {
    const { pos, w, n, cellStart, cellEntry, tableSize: ts } = this;
    const inv = 1 / minD;
    const hash = (xi, yi, zi) => Math.abs((xi * 92837111) ^ (yi * 689287499) ^ (zi * 283923481)) % ts;
    cellStart.fill(0);
    for (let i = 0; i < n; i++) cellStart[hash(Math.floor(pos[3 * i] * inv), Math.floor(pos[3 * i + 1] * inv), Math.floor(pos[3 * i + 2] * inv))]++;
    let start = 0;
    for (let c = 0; c < ts; c++) { start += cellStart[c]; cellStart[c] = start; }
    cellStart[ts] = start;
    for (let i = 0; i < n; i++) {
      const hsh = hash(Math.floor(pos[3 * i] * inv), Math.floor(pos[3 * i + 1] * inv), Math.floor(pos[3 * i + 2] * inv));
      cellEntry[--cellStart[hsh]] = i;
    }
    const skip = Math.ceil((1.3 * minD) / this.rest);
    const minD2 = minD * minD;
    for (let i = 0; i < n; i++) {
      const i3 = 3 * i;
      const xi = Math.floor(pos[i3] * inv), yi = Math.floor(pos[i3 + 1] * inv), zi = Math.floor(pos[i3 + 2] * inv);
      for (let x = xi - 1; x <= xi + 1; x++) for (let y = yi - 1; y <= yi + 1; y++) for (let z = zi - 1; z <= zi + 1; z++) {
        const hsh = hash(x, y, z);
        for (let e = cellStart[hsh], end = cellStart[hsh + 1]; e < end; e++) {
          const j = cellEntry[e];
          if (j - i <= skip) continue; // each pair once, and not near neighbours along the rope
          const j3 = 3 * j;
          const dx = pos[j3] - pos[i3], dy = pos[j3 + 1] - pos[i3 + 1], dz = pos[j3 + 2] - pos[i3 + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= minD2 || d2 < 1e-12) continue;
          const wi = w[i], wj = w[j], ws = wi + wj;
          if (ws === 0) continue;
          const d = Math.sqrt(d2), s = (minD - d) / (d * ws);
          pos[i3] -= dx * s * wi; pos[i3 + 1] -= dy * s * wi; pos[i3 + 2] -= dz * s * wi;
          pos[j3] += dx * s * wj; pos[j3 + 1] += dy * s * wj; pos[j3 + 2] += dz * s * wj;
        }
      }
    }
  }

  // The rope against itself, segment against segment (capsules of radius minD / 2). Particles alone would leave
  // gaps: with particles further apart than the rope is thick, a crossing rope slips between two of them.
  //  * broad phase: segment midpoints in a spatial hash with cells of (segment length + minD), so two segments that
  //    can touch are in neighbouring cells
  //  * narrow phase: closest points of the two segments; if nearer than minD, the four end particles are moved
  //    apart, each by its share (how close the contact is to it, and its inverse mass)
  //  * skipped: segments that share a particle or are next to one that does, and any segment with a held
  //    (kinematic) end: what is in a fist is packed by the fist, not by this
  // maxPush limits the correction per substep, so a deep overlap is resolved over a few substeps instead of being
  // shot apart.
  selfCollideSeg(minD, maxPush = 0.006) {
    const { pos, w, n, cellStart, cellEntry, tableSize: ts } = this;
    const m = n - 1, cell = this.rest + minD, inv = 1 / cell, minD2 = minD * minD;
    const hash = (xi, yi, zi) => Math.abs((xi * 92837111) ^ (yi * 689287499) ^ (zi * 283923481)) % ts;
    const mid = this._mid || (this._mid = new Float32Array(3 * n)), cel = this._cel || (this._cel = new Int32Array(3 * n));
    cellStart.fill(0);
    for (let i = 0, a = 0; i < m; i++, a += 3) {
      mid[a] = (pos[a] + pos[a + 3]) / 2; mid[a + 1] = (pos[a + 1] + pos[a + 4]) / 2; mid[a + 2] = (pos[a + 2] + pos[a + 5]) / 2;
      cel[a] = Math.floor(mid[a] * inv); cel[a + 1] = Math.floor(mid[a + 1] * inv); cel[a + 2] = Math.floor(mid[a + 2] * inv);
      cellStart[hash(cel[a], cel[a + 1], cel[a + 2])]++;
    }
    let start = 0;
    for (let c = 0; c < ts; c++) { start += cellStart[c]; cellStart[c] = start; }
    cellStart[ts] = start;
    for (let i = 0, a = 0; i < m; i++, a += 3) cellEntry[--cellStart[hash(cel[a], cel[a + 1], cel[a + 2])]] = i;
    const reach2 = cell * cell;
    for (let i = 0, a = 0; i < m; i++, a += 3) {
      const wa0 = w[i], wa1 = w[i + 1];
      if (wa0 === 0 || wa1 === 0) continue;
      for (let x = cel[a] - 1; x <= cel[a] + 1; x++) for (let y = cel[a + 1] - 1; y <= cel[a + 1] + 1; y++) for (let z = cel[a + 2] - 1; z <= cel[a + 2] + 1; z++) {
        const hsh = hash(x, y, z);
        for (let e = cellStart[hsh], end = cellStart[hsh + 1]; e < end; e++) {
          const j = cellEntry[e];
          if (j - i <= 2) continue; // each pair once; not neighbours along the rope
          const b = 3 * j, wb0 = w[j], wb1 = w[j + 1];
          if (wb0 === 0 || wb1 === 0) continue;
          let dx = mid[b] - mid[a], dy = mid[b + 1] - mid[a + 1], dz = mid[b + 2] - mid[a + 2];
          if (dx * dx + dy * dy + dz * dz > reach2) continue;
          // closest points of segment A (p + s u) and segment B (q + t v), s and t in 0..1
          const ux = pos[a + 3] - pos[a], uy = pos[a + 4] - pos[a + 1], uz = pos[a + 5] - pos[a + 2];
          const vx = pos[b + 3] - pos[b], vy = pos[b + 4] - pos[b + 1], vz = pos[b + 5] - pos[b + 2];
          const rx = pos[a] - pos[b], ry = pos[a + 1] - pos[b + 1], rz = pos[a + 2] - pos[b + 2];
          const A = ux * ux + uy * uy + uz * uz, E = vx * vx + vy * vy + vz * vz, F = vx * rx + vy * ry + vz * rz;
          let s = 0, t = 0;
          if (A > 1e-12 && E > 1e-12) {
            const C = ux * rx + uy * ry + uz * rz, B = ux * vx + uy * vy + uz * vz, den = A * E - B * B;
            s = den > 1e-12 ? Math.min(1, Math.max(0, (B * F - C * E) / den)) : 0.5;
            t = (B * s + F) / E;
            if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -C / A)); } else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (B - C) / A)); }
          }
          dx = -rx + vx * t - ux * s; dy = -ry + vy * t - uy * s; dz = -rz + vz * t - uz * s; // from A's point to B's
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= minD2) continue;
          let d = Math.sqrt(d2);
          if (d < 1e-6) { dx = 0; dy = 1; dz = 0; d = 1; } // exactly crossing: one goes up
          const a0 = 1 - s, a1 = s, b0 = 1 - t, b1 = t;
          const ws = wa0 * a0 * a0 + wa1 * a1 * a1 + wb0 * b0 * b0 + wb1 * b1 * b1;
          if (ws < 1e-12) continue;
          const k = Math.min(minD - (d2 < 1e-12 ? 0 : d), maxPush) / (d * ws);
          dx *= k; dy *= k; dz *= k;
          pos[a] -= dx * wa0 * a0; pos[a + 1] -= dy * wa0 * a0; pos[a + 2] -= dz * wa0 * a0;
          pos[a + 3] -= dx * wa1 * a1; pos[a + 4] -= dy * wa1 * a1; pos[a + 5] -= dz * wa1 * a1;
          pos[b] += dx * wb0 * b0; pos[b + 1] += dy * wb0 * b0; pos[b + 2] += dz * wb0 * b0;
          pos[b + 3] += dx * wb1 * b1; pos[b + 4] += dy * wb1 * b1; pos[b + 5] += dz * wb1 * b1;
          this.selfHits++;
        }
      }
    }
  }

  // current length / rest length − 1 (how much the rope is stretched overall)
  stretch() {
    const { pos, n } = this;
    let L = 0;
    for (let i = 0; i < n - 1; i++) {
      const a = 3 * i, b = a + 3;
      L += Math.hypot(pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
    }
    return L / (this.rest * (n - 1)) - 1;
  }

  // { max, rms } particle speed; max is NaN once the simulation has blown up
  speeds() {
    const v = this.vel;
    let m = 0, sum = 0;
    for (let i = 0; i < v.length; i += 3) {
      const s = v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2];
      if (s !== s) return { max: NaN, rms: NaN };
      if (s > m) m = s;
      sum += s;
    }
    return { max: Math.sqrt(m), rms: Math.sqrt(sum / this.n) };
  }
}
