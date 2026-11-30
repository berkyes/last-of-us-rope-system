// Smoothing helpers for everything a hand does. Nothing a hand follows is used raw: targets come from poses that
// switch, from simulated cable particles and from limits, and all of those jump.

// Critically damped follow (the "SmoothDamp" spring): cur goes to target with continuous velocity, no overshoot.
// vel is the follower's velocity (kept by the caller). smoothTime: about the time to get there; maxSpeed: m/s.
export function smoothDampV(cur, target, vel, smoothTime, maxSpeed, dt) {
  if (!(dt > 0)) return cur;
  const omega = 2 / smoothTime, x = omega * dt, e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  let cx = cur.x - target.x, cy = cur.y - target.y, cz = cur.z - target.z;
  const maxC = maxSpeed * smoothTime, l = Math.hypot(cx, cy, cz);
  if (l > maxC) { const k = maxC / l; cx *= k; cy *= k; cz *= k; }
  const tx = cur.x - cx, ty = cur.y - cy, tz = cur.z - cz;
  const ax = (vel.x + omega * cx) * dt, ay = (vel.y + omega * cy) * dt, az = (vel.z + omega * cz) * dt;
  vel.x = (vel.x - omega * ax) * e; vel.y = (vel.y - omega * ay) * e; vel.z = (vel.z - omega * az) * e;
  cur.x = tx + (cx + ax) * e; cur.y = ty + (cy + ay) * e; cur.z = tz + (cz + az) * e;
  return cur;
}

// A weight that eases in and out: two first-order stages, so it starts and stops with no kink.
// o[k1] is the hidden first stage, o[k] the value.
export function ease2(o, k, k1, goal, rate, dt) {
  const a = 1 - Math.exp(-rate * dt);
  o[k1] += (goal - o[k1]) * a;
  o[k] += (o[k1] - o[k]) * a;
  return o[k];
}
