// Development ("blockout") grid textures, drawn at load: the six patterns used across the scene, in the sibling
// projects' slate-blue palette, plus tinted versions (the tint option). Nothing to download or embed.
//
//   checker   4x4 cells in two alternating tones, heavier lines every two cells
//   tri       dark panel with a 2x2 grid and both diagonals (triangles)
//   panel     2x2 cells, each with an inset lighter frame
//   panels    4x4 cells with slightly different tones, each with an inset frame
// `light` picks the lighter blue palette; `tint` (hex) recolours the pattern around that colour.
//
// faceUV() gives a mesh UVs that follow its own faces (see there), so the grid has the same size everywhere
// whatever UVs the model came with: one texture repeat per `tile` metres.
import * as THREE from 'three';

const PAL = {
  dark: { a: [48, 54, 72], b: [43, 47, 65], line: [35, 38, 55], frame: [57, 60, 79], deep: [29, 31, 44], deepLine: [23, 25, 37] },
  light: { a: [84, 92, 128], b: [72, 79, 112], line: [60, 66, 98], frame: [100, 107, 143], deep: [62, 68, 100], deepLine: [52, 57, 86] },
};
const css = (c, k = 1) => `rgb(${c.map((v) => Math.round(Math.min(255, v * k))).join(',')})`;
// the same pattern around another colour: keeps each tone's brightness relative to the palette's main tone
function tinted(pal, hex) {
  const t = new THREE.Color(hex).convertLinearToSRGB(), base = [t.r * 255, t.g * 255, t.b * 255], ref = (pal.a[0] + pal.a[1] + pal.a[2]) / 3;
  const out = {};
  for (const k of Object.keys(pal)) { const l = (pal[k][0] + pal[k][1] + pal[k][2]) / 3 / ref; out[k] = base.map((v) => v * l); }
  return out;
}
// repeatable pseudo-random tone per cell
const cellTone = (i, j) => { const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return s - Math.floor(s); };

export function devTexture(kind = 'panels', { light = false, tint = null, size = 512, renderer = null } = {}) {
  const pal = tint != null ? tinted(light ? PAL.light : PAL.dark, tint) : light ? PAL.light : PAL.dark;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d'), S = size;
  const line = (x0, y0, x1, y1, w, c) => { g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
  if (kind === 'checker') {
    const n = 4, c = S / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { g.fillStyle = css((i + j) % 2 ? pal.b : pal.a); g.fillRect(i * c, j * c, c, c); }
    for (let i = 0; i <= n; i++) { const w = i % 2 ? S / 256 : S / 128; line(i * c, 0, i * c, S, w, css(pal.line)); line(0, i * c, S, i * c, w, css(pal.line)); }
  } else if (kind === 'tri') {
    g.fillStyle = css(pal.deep); g.fillRect(0, 0, S, S);
    const w = S / 128, c = css(pal.deepLine);
    for (const p of [0, S / 2, S]) { line(p, 0, p, S, w, c); line(0, p, S, p, w, c); }
    for (const [x, y] of [[0, 0], [S / 2, 0], [0, S / 2], [S / 2, S / 2]]) { line(x, y, x + S / 2, y + S / 2, w, c); line(x + S / 2, y, x, y + S / 2, w, c); }
  } else {
    const n = kind === 'panel' ? 2 : 4, c = S / n, gap = S / 256, fr = S / 128;
    g.fillStyle = css(pal.line); g.fillRect(0, 0, S, S);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const k = kind === 'panel' ? 1 : 0.9 + 0.16 * cellTone(i, j);
      g.fillStyle = css(pal.frame, k); g.fillRect(i * c + gap, j * c + gap, c - 2 * gap, c - 2 * gap);
      g.fillStyle = css((i + j) % 2 && kind === 'panel' ? pal.b : pal.a, k); g.fillRect(i * c + gap + fr, j * c + gap + fr, c - 2 * (gap + fr), c - 2 * (gap + fr));
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;
  return tex;
}

// UVs that follow the model's own faces, so the grid looks deliberate on every surface:
//  - each flat face (a connected set of coplanar triangles) gets its own flat projection, never a skewed one
//    (bevels and slanted faces included);
//  - the grid runs along that face's edges: the direction most of its outline follows (so a slanted beam's grid
//    runs along the beam, a stair's side face stays level), with u the more horizontal of the two;
//  - it starts at the face's corner, and a face narrower than a grid cell (a bevel) sits in the middle of one cell,
//    so no stray grid line runs along it.
// tile: metres per texture repeat; cells: grid cells per repeat (for the narrow-face rule).
// The mesh's current world matrix is used: call it with the mesh where it will stay (or at a known pose).
export function faceUV(mesh, tile = 1, cells = 4) {
  if (mesh.geometry.index) mesh.geometry = mesh.geometry.toNonIndexed();
  const geo = mesh.geometry, pos = geo.attributes.position, nV = pos.count, nT = nV / 3;
  mesh.updateWorldMatrix(true, false);
  const P = new Float64Array(nV * 3), v = new THREE.Vector3();
  for (let i = 0; i < nV; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld); P[3 * i] = v.x; P[3 * i + 1] = v.y; P[3 * i + 2] = v.z; }
  const at = (i, out) => out.set(P[3 * i], P[3 * i + 1], P[3 * i + 2]);
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const vkey = (i) => `${Math.round(P[3 * i] * 1000)},${Math.round(P[3 * i + 1] * 1000)},${Math.round(P[3 * i + 2] * 1000)}`;
  // triangles by plane
  const planes = new Map(), N = new Float64Array(nT * 3);
  for (let t = 0; t < nT; t++) {
    at(3 * t, A); at(3 * t + 1, B); at(3 * t + 2, C);
    n.subVectors(B, A).cross(e1.subVectors(C, A));
    const l = n.length();
    if (l < 1e-12) continue;
    n.multiplyScalar(1 / l);
    N[3 * t] = n.x; N[3 * t + 1] = n.y; N[3 * t + 2] = n.z;
    const k = `${Math.round(n.x * 30)},${Math.round(n.y * 30)},${Math.round(n.z * 30)},${Math.round(n.dot(A) / 0.005)}`;
    (planes.get(k) || planes.set(k, []).get(k)).push(t);
  }
  const uv = new Float32Array(nV * 2), cell = tile / cells;
  const parent = new Int32Array(nT);
  const find = (x) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  for (const tris of planes.values()) {
    // connected faces within the plane (triangles that share an edge)
    for (const t of tris) parent[t] = t;
    const edges = new Map();
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const i = 3 * t + k, j = 3 * t + ((k + 1) % 3), a = vkey(i), b = vkey(j), key = a < b ? a + '|' + b : b + '|' + a;
        const e = edges.get(key);
        if (e) { e.n++; parent[find(t)] = find(e.t); } else edges.set(key, { n: 1, t, i, j });
      }
    }
    const faces = new Map();
    for (const t of tris) { const r = find(t); (faces.get(r) || faces.set(r, { tris: [], edges: [] }).get(r)).tris.push(t); }
    for (const e of edges.values()) if (e.n === 1) faces.get(find(e.t)).edges.push(e);
    for (const face of faces.values()) {
      const t0 = face.tris[0];
      n.set(N[3 * t0], N[3 * t0 + 1], N[3 * t0 + 2]);
      // a basis in the plane, then the direction most of the outline follows (folded to a quarter turn: an edge
      // and one square to it count as the same grid direction)
      e1.set(0, 1, 0); if (Math.abs(n.y) > 0.9) e1.set(1, 0, 0);
      e1.cross(n).normalize(); e2.crossVectors(n, e1);
      const bins = new Float64Array(45), sc = new Float64Array(45), ss = new Float64Array(45);
      for (const e of face.edges) {
        at(e.i, A); at(e.j, B); B.sub(A);
        const len = B.length(); if (len < 1e-6) continue;
        const ang = Math.atan2(B.dot(e2), B.dot(e1)), q = ((ang % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
        const bin = Math.round((q / (Math.PI / 2)) * 45) % 45;
        bins[bin] += len; sc[bin] += len * Math.cos(4 * ang); ss[bin] += len * Math.sin(4 * ang);
      }
      let best = 0; for (let k = 1; k < 45; k++) if (bins[k] > bins[best]) best = k;
      const th = bins[best] > 0 ? Math.atan2(ss[best], sc[best]) / 4 : 0;
      const dA = A.copy(e1).multiplyScalar(Math.cos(th)).addScaledVector(e2, Math.sin(th)), dB = B.crossVectors(n, dA);
      // u: the more horizontal of the two (level faces: the one along X); both made to point the positive way
      const pickA = Math.abs(dA.y) < Math.abs(dB.y) - 1e-4 || (Math.abs(Math.abs(dA.y) - Math.abs(dB.y)) <= 1e-4 && Math.abs(dA.x) >= Math.abs(dB.x));
      const U = (pickA ? dA : dB).clone(), V = (pickA ? dB : dA).clone();
      const pos1 = (w) => { const m = Math.abs(w.x) >= Math.abs(w.y) && Math.abs(w.x) >= Math.abs(w.z) ? w.x : Math.abs(w.y) >= Math.abs(w.z) ? w.y : w.z; if (m < 0) w.negate(); };
      pos1(U); if (Math.abs(V.y) > 1e-4) { if (V.y < 0) V.negate(); } else pos1(V);
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (const t of face.tris) for (let k = 0; k < 3; k++) { at(3 * t + k, C); const a = C.dot(U), b = C.dot(V); u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b); }
      if (u1 - u0 < 0.6 * cell) u0 -= (cell - (u1 - u0)) / 2;
      if (v1 - v0 < 0.6 * cell) v0 -= (cell - (v1 - v0)) / 2;
      for (const t of face.tris) for (let k = 0; k < 3; k++) { const i = 3 * t + k; at(i, C); uv[2 * i] = (C.dot(U) - u0) / tile; uv[2 * i + 1] = (C.dot(V) - v0) / tile; }
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
