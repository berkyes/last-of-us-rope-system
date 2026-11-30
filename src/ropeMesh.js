// Rope rendering: a tube rebuilt every frame through the particles.
//  * smooth: a uniform Catmull-Rom spline through the particles, `sub` rings per segment
//  * no twist popping: rotation-minimising (parallel transport) frames, the first frame carried over from the
//    previous frame so the texture does not spin as the rope moves
//  * the texture sticks to the rope: v runs along the REST length, so a stretched rope stretches its strands
// plus a procedural 3-strand laid-rope texture (albedo + normal map), tileable, made at load.
import * as THREE from 'three';

export class RopeMesh {
  constructor(material, { radial = 12, sub = 3 } = {}) {
    this.radial = radial;
    this.sub = sub;
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.n0 = new THREE.Vector3(0, 0, 1); // first frame normal, carried between frames
    this.count = 0;
  }

  setCount(n) {
    if (n === this.count) return;
    this.count = n;
    const K = (n - 1) * this.sub + 1, R = this.radial;
    this.K = K;
    this.S = new Float32Array(3 * K);   // spline samples
    this.T = new Float32Array(3 * K);   // tangents
    this.sv = new Float32Array(K);      // rest arc length (in segments) per sample
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * K * (R + 1)), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(3 * K * (R + 1)), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(2 * K * (R + 1)), 2).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let k = 0; k < K - 1; k++) for (let j = 0; j < R; j++) {
      const a = k * (R + 1) + j, b = a + R + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1); // counter-clockwise seen from OUTSIDE (it used to be inside out:
      // the front faces pointed inward, so only the far inner wall of the tube was drawn)
    }
    g.setIndex(idx);
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
    // ring directions (cos, sin)
    this.cs = new Float32Array(2 * (R + 1));
    for (let j = 0; j <= R; j++) { const a = (j / R) * Math.PI * 2; this.cs[2 * j] = Math.cos(a); this.cs[2 * j + 1] = Math.sin(a); }
  }

  // pos: particle positions (3n), rest: rest segment length, r: rope radius, twist: strand pitch factor
  // (n may be smaller than the allocated count: only the first n particles are drawn, nothing is reallocated)
  update(pos, n, rest, r, twist) {
    if (n > this.count) this.setCount(n);
    const { S, T, sv, sub, radial: R, cs } = this;
    const K = (n - 1) * sub + 1;
    this.mesh.geometry.setDrawRange(0, (K - 1) * R * 6);
    // 1) Catmull-Rom samples (end tangents from mirrored ghost points)
    const P = (i, c) => {
      if (i < 0) return 2 * pos[c] - pos[3 + c];
      if (i > n - 1) return 2 * pos[3 * (n - 1) + c] - pos[3 * (n - 2) + c];
      return pos[3 * i + c];
    };
    let k = 0;
    for (let i = 0; i < n - 1; i++) {
      for (let s = 0; s < sub; s++, k++) {
        const t = s / sub, t2 = t * t, t3 = t2 * t;
        for (let c = 0; c < 3; c++) {
          const p0 = P(i - 1, c), p1 = P(i, c), p2 = P(i + 1, c), p3 = P(i + 2, c);
          S[3 * k + c] = 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
        }
        sv[k] = i + t;
      }
    }
    S[3 * k] = pos[3 * (n - 1)]; S[3 * k + 1] = pos[3 * (n - 1) + 1]; S[3 * k + 2] = pos[3 * (n - 1) + 2]; sv[k] = n - 1;
    // 2) tangents
    for (let k = 0; k < K; k++) {
      const a = Math.max(0, k - 1), b = Math.min(K - 1, k + 1);
      let x = S[3 * b] - S[3 * a], y = S[3 * b + 1] - S[3 * a + 1], z = S[3 * b + 2] - S[3 * a + 2];
      const l = Math.hypot(x, y, z) || 1;
      T[3 * k] = x / l; T[3 * k + 1] = y / l; T[3 * k + 2] = z / l;
    }
    // 3) parallel-transport frames + ring vertices
    const g = this.mesh.geometry;
    const pa = g.attributes.position.array, na = g.attributes.normal.array, ua = g.attributes.uv.array;
    let nx = this.n0.x, ny = this.n0.y, nz = this.n0.z;
    const vScale = (rest / (2 * Math.PI * r)) * twist; // one texture tile = one strand turn
    for (let k = 0; k < K; k++) {
      const tx = T[3 * k], ty = T[3 * k + 1], tz = T[3 * k + 2];
      // project the previous normal onto the plane of this tangent
      const d = nx * tx + ny * ty + nz * tz;
      nx -= tx * d; ny -= ty * d; nz -= tz * d;
      let l = Math.hypot(nx, ny, nz);
      if (l < 1e-6) { // tangent parallel to the old normal: pick any perpendicular
        if (Math.abs(tx) < 0.9) { nx = 0; ny = -tz; nz = ty; } else { nx = tz; ny = 0; nz = -tx; }
        l = Math.hypot(nx, ny, nz);
      }
      nx /= l; ny /= l; nz /= l;
      if (k === 0) this.n0.set(nx, ny, nz);
      const bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
      const px = S[3 * k], py = S[3 * k + 1], pz = S[3 * k + 2];
      const v = sv[k] * vScale;
      for (let j = 0; j <= R; j++) {
        const c = cs[2 * j], s = cs[2 * j + 1];
        const ox = nx * c + bx * s, oy = ny * c + by * s, oz = nz * c + bz * s;
        const o = 3 * (k * (R + 1) + j);
        pa[o] = px + ox * r; pa[o + 1] = py + oy * r; pa[o + 2] = pz + oz * r;
        na[o] = ox; na[o + 1] = oy; na[o + 2] = oz;
        const u = 2 * (k * (R + 1) + j);
        ua[u] = j / R; ua[u + 1] = v;
      }
    }
    g.attributes.position.needsUpdate = g.attributes.normal.needsUpdate = g.attributes.uv.needsUpdate = true;
  }
}

// 3-strand laid rope, tileable: u = around the rope (0..1), v = along it (one tile = one strand turn).
// Strands are the stripes of frac(3u + 3v); each is rounded, with fine fibres twisted the other way and a little
// per-pixel fuzz. Returns { map (sRGB, near-white so material.color tints it), normalMap }.
export function makeRopeTextures(size = 256) {
  const H = new Float32Array(size * size);
  const alb = new Uint8Array(4 * size * size);
  const rnd = mulberry32(7);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const a = fract(3 * u + 3 * v);                       // position across the strand (0..1)
    const strand = Math.pow(Math.sin(Math.PI * a), 0.55); // rounded strand profile
    const fib = fract(26 * u - 13 * v);                   // fibres, opposite lay
    const fibre = Math.pow(Math.sin(Math.PI * fib), 2);
    const fuzz = rnd();
    H[y * size + x] = strand * 0.85 + fibre * 0.1 * strand + fuzz * 0.04;
    const groove = Math.pow(strand, 0.8);                 // dark between the strands
    const c = (0.42 + 0.58 * groove) * (0.9 + 0.1 * fibre) * (0.94 + 0.12 * fuzz);
    const o = 4 * (y * size + x);
    alb[o] = alb[o + 1] = alb[o + 2] = Math.min(255, Math.round(255 * c)); alb[o + 3] = 255;
  }
  const nrm = new Uint8Array(4 * size * size);
  const st = 2.2; // normal strength
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const hx = H[y * size + ((x + 1) % size)] - H[y * size + ((x - 1 + size) % size)];
    const hy = H[((y + 1) % size) * size + x] - H[((y - 1 + size) % size) * size + x];
    let nx = -hx * st, ny = -hy * st, nz = 1;
    const l = Math.hypot(nx, ny, nz);
    const o = 4 * (y * size + x);
    nrm[o] = Math.round((nx / l * 0.5 + 0.5) * 255); nrm[o + 1] = Math.round((ny / l * 0.5 + 0.5) * 255);
    nrm[o + 2] = Math.round((nz / l * 0.5 + 0.5) * 255); nrm[o + 3] = 255;
  }
  const mk = (data, srgb) => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { map: mk(alb, true), normalMap: mk(nrm, false) };
}

const fract = (x) => x - Math.floor(x);
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
