// Blockout level: a yard cut in two by a chain-link fence. The generator (cable fixed to it) is on the south side,
// the power panel on the north side. The only way round is a gate far to the east, and the cable is too short for
// that: it has to go over the fence.
//
// Everything is an axis-aligned box. One list drives the meshes and all three kinds of collision:
//   player  the character's circle is pushed out of the box's footprint
//   rope    cable particles collide with it (signed distance), so it must be at least ~0.2 m thick
//   cam     the camera is pulled in front of it (the fence is see-through, so it is not `cam`)
// Axes: Y up, metres. North is -Z.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { devTexture } from '../devtex.js';

export const FENCE_H = 2.6;

// models: { generator, panel } (Object3Ds from the GLB files made in Blender, see main.js)
export function buildLevel(scene, renderer, models) {
  const boxes = [];
  // walls: thin upright walls (the fences) the cable may only cross OVER THE TOP. { axis: 'z' | 'x', at, from, to,
  // top }: the wall is the plane axis = at, from..to along the other axis, up to top. See RopeSim.collideWalls.
  const walls = [];
  const group = new THREE.Group();
  scene.add(group);
  // a phone (fewer lights, cheaper materials); ?phone does the same on a desktop, for tests
  const phone = !!renderer?.capabilities && /Android|iPhone|iPad/i.test(navigator.userAgent) || /[?&]phone(&|=|$)/.test(location.search);

  // ---- materials: development grids (1 repeat = 2 m), tinted per role
  const tex = (kind, opt) => devTexture(kind, { renderer, ...opt });
  const M = {
    ground: new THREE.MeshLambertMaterial({ map: tex('checker') }),
    wall: new THREE.MeshStandardMaterial({ map: tex('panels', { light: true }), roughness: 0.9 }),
    // (the blocks in the yard: the walls' own panels, same cells (0.5 m) as on the walls, see boxGeo)
    block: null,
    // (the power panel's cabinet, painted steel: it glows green on and off until the power is on, see updateGlow)
    box: new THREE.MeshStandardMaterial({ color: 0x4f8f6a, roughness: 0.45, metalness: 0.35, emissive: 0x2bff6a, emissiveIntensity: 0 }),
    // (the fence's posts and rails: the plug's metal tip (0xb8bcc8, metalness 0.9, roughness 0.3), a little darker)
    metal: new THREE.MeshStandardMaterial({ color: 0x969aa6, metalness: 0.9, roughness: 0.3 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x23262f, roughness: 0.7 }),
    yellow: new THREE.MeshStandardMaterial({ color: 0xffc928, roughness: 0.5 }),
  };
  M.block = M.wall; // (the blocks and the building keep the light panels)
  // the yard's outer walls: the ground's own texture (the dark checker, 4 x 4 cells, heavier lines every two),
  // brightened as the ground is, so walls and floor are one surface
  M.outer = new THREE.MeshStandardMaterial({ map: tex('checker'), roughness: 0.9 });
  M.outer.color.setRGB(1.9, 2.0, 2.1, THREE.LinearSRGBColorSpace);
  // a model from Blender: every mesh casts and takes shadows; a material named 'body' is the power panel's glowing one
  function prepModel(root) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = o.receiveShadow = true;
      if (o.material?.name === 'body') o.material = M.box;
    });
    return root;
  }
  M.ground.map.repeat.set(40, 40);
  M.ground.color.setRGB(1.9, 2.0, 2.1, THREE.LinearSRGBColorSpace);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), M.ground);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  group.add(ground);

  // A box whose faces each hold a WHOLE number of the texture's grid cells, edge to edge: along each side of a face
  // the cells are made as near their own size (TILE / CELLS = 0.5 m) as fits a whole number of them, at least one.
  // So every grid line starts and ends at the box's edges and no face has a cut-off strip of a cell.
  const TILE = 2, CELLS = 4;
  function boxGeo(w, h, d) {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv, dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
    const fit = (len) => Math.max(1, Math.round(len / (TILE / CELLS))) / CELLS; // (texture repeats across that side)
    for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, uv.getX(i) * fit(dims[f][0]), uv.getY(i) * fit(dims[f][1]));
    }
    return g;
  }
  // add a box: centre x/z, bottom y, size. flags: player / rope / cam collision, mesh on / off
  function box(x, z, w, d, h, mat, { y = 0, player = true, rope = true, cam = true, mesh = true, shadow = true } = {}) {
    const b = { x0: x - w / 2, x1: x + w / 2, y0: y, y1: y + h, z0: z - d / 2, z1: z + d / 2, player, rope, cam };
    boxes.push(b);
    if (mesh) {
      const m = new THREE.Mesh(boxGeo(w, h, d), mat);
      m.position.set(x, y + h / 2, z);
      m.castShadow = shadow; m.receiveShadow = true;
      group.add(m);
      b.mesh = m;
    }
    return b;
  }
  const deco = (x, y, z, w, h, d, mat) => { // mesh only, no collision
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
    return m;
  };
  // a round tube (mesh only, no collision): centre x, y, z, radius, length, along 'x' | 'y' | 'z'
  const tube = (x, y, z, r, len, axis, mat) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 16), mat);
    if (axis === 'x') m.rotation.z = Math.PI / 2; else if (axis === 'z') m.rotation.x = Math.PI / 2;
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
    return m;
  };

  // ---- perimeter
  const X = 13, ZS = 11, ZN = -11, WH = 3.4;
  box(0, ZS + 0.3, 2 * X + 1.2, 0.6, WH, M.outer);
  box(0, ZN - 0.3, 2 * X + 1.2, 0.6, WH, M.outer);
  box(-X - 0.3, 0, 0.6, ZS - ZN, WH, M.outer);
  box(X + 0.3, 0, 0.6, ZS - ZN, WH, M.outer);

  // ---- the fence along z = 0, with a gate gap far east
  const GATE = [5.6, 7.6];
  const fenceTex = chainLinkTexture(renderer);
  // (galvanised steel: fairly metallic, the round wires lit by the normal map. Alpha to coverage: smooth wire edges
  // with the renderer's MSAA instead of the jagged cut of a plain alpha test)
  // On phones the wire is lit with Phong instead (the normal map and a sharp specular keep it round and shiny): the
  // chain link covers much of the screen, and Phong is about 40 % cheaper per pixel there (measured, ?perf&phone).
  const fenceMat = phone
    ? new THREE.MeshPhongMaterial({ map: fenceTex.map, normalMap: fenceTex.normalMap, shininess: 60, specular: 0x777777, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide })
    : new THREE.MeshStandardMaterial({ map: fenceTex.map, normalMap: fenceTex.normalMap, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.42, metalness: 0.65 });
  // the chain link of a panel: exactly between the bottom rail and the top rail (centre to centre, so its edges are
  // hidden inside the tubes and nothing of it shows below the bottom rail or above the top one)
  const RAIL_LO = 0.06, RAIL_R = 0.035;
  // (the fence is drawn as TWO meshes in all: every chain-link panel merged into one, every post, cap and rail into
  // another. Built piece by piece, it was some 35 draw calls, each drawn again into the shadow map.)
  const linkGeos = [], metalGeos = [];
  function linkPanel(len, cx, cz, rotY) {
    const hgt = FENCE_H - RAIL_LO, g = new THREE.PlaneGeometry(len, hgt);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * len / FENCE_TILE, uv.getY(i) * hgt / FENCE_TILE);
    linkGeos.push(g.rotateY(rotY).translate(cx, RAIL_LO + hgt / 2, cz));
  }
  // a round tube of the fence's frame: centre x, y, z, radius, length, along 'x' | 'y' | 'z'
  function ftube(x, y, z, r, len, axis) {
    const g = new THREE.CylinderGeometry(r, r, len, 16);
    if (axis === 'x') g.rotateZ(Math.PI / 2); else if (axis === 'z') g.rotateX(Math.PI / 2);
    metalGeos.push(g.translate(x, y, z));
  }
  function fence(xa, xb) {
    const len = xb - xa, cx = (xa + xb) / 2;
    // (collision: up to the TOP of the top rail, so a cable over the fence lies on the rail and not sunk into it)
    box(cx, 0, len, 0.2, FENCE_H + 0.035, null, { cam: false, mesh: false });
    walls.push({ axis: 'z', at: 0, from: xa, to: xb, top: FENCE_H + 0.035 });
    linkPanel(len, cx, 0, 0);
    ftube(cx, FENCE_H, 0, RAIL_R, len, 'x');             // top rail
    ftube(cx, RAIL_LO, 0, RAIL_R, len, 'x');              // bottom rail
    const n = Math.max(1, Math.round(len / 2.4));
    for (let i = 0; i <= n; i++) {
      const px = xa + (len * i) / n;
      ftube(px, FENCE_H / 2 + 0.05, 0, 0.045, FENCE_H + 0.1, 'y'); // posts
      ftube(px, FENCE_H + 0.1, 0, 0.052, 0.02, 'y');                // (the post's cap)
      // ... whose tops stand 10 cm above the rail: the cable collides with them too (it cannot slide along the top
      // of the fence past a post, and does not hang through one). As deep as the fence's own collision.
      box(px, 0, 0.09, 0.2, 0.1, null, { y: FENCE_H, player: false, cam: false, mesh: false });
    }
  }
  fence(-X, GATE[0]);
  fence(GATE[1], X);
  // the open gate leaf, swung north: as high as the fence, framed like it (top and bottom rails, an upright at its
  // free end; the hinge end is at the fence's post)
  box(GATE[1] + 0.05, -0.95, 0.2, 1.9, FENCE_H + 0.035, null, { cam: false, mesh: false });
  walls.push({ axis: 'x', at: GATE[1] + 0.05, from: -1.9, to: 0, top: FENCE_H + 0.035 });
  {
    const gx = GATE[1] + 0.05;
    linkPanel(1.9, gx, -0.95, Math.PI / 2);
    ftube(gx, FENCE_H, -0.95, RAIL_R, 1.9, 'z');   // top rail
    ftube(gx, RAIL_LO, -0.95, RAIL_R, 1.9, 'z');   // bottom rail
    ftube(gx, (FENCE_H + RAIL_R) / 2, -1.9, RAIL_R, FENCE_H + RAIL_R, 'y'); // the upright at its free end
  }
  const linkMesh = new THREE.Mesh(mergeGeometries(linkGeos), fenceMat);
  linkMesh.castShadow = true;
  const frameMesh = new THREE.Mesh(mergeGeometries(metalGeos), M.metal);
  frameMesh.castShadow = frameMesh.receiveShadow = true;
  group.add(linkMesh, frameMesh);
  const linkMeshes = [linkMesh];

  // ---- south side: generator + clutter
  const GEN = { x: -5, z: 3.4 };
  // (the colliders stay plain boxes; what is drawn is the detailed model, props.js, inside each)
  box(GEN.x, GEN.z, 1.9, 1.05, 1.15, null, { mesh: false });
  // (the model's origin is its footprint's centre on the floor; the cable's outlet gland is at (1.0, 0.55, 0))
  const genModel = prepModel(models.generator);
  genModel.position.set(GEN.x, 0, GEN.z);
  group.add(genModel);
  const anchor = new THREE.Vector3(GEN.x + 1.0, 0.55, GEN.z);             // (the cable outlet's gland)
  // (what were crates are now blocks like the others: same places and sizes, the walls' panels)
  const crate = (x, z, w, d, h) => box(x, z, w, d, h, M.block);
  crate(1.6, 1.4, 0.9, 0.9, 0.9);
  crate(2.55, 1.3, 0.7, 0.7, 0.6);
  box(-9.2, 6.2, 3.2, 0.6, 0.95, M.block);                              // barrier
  box(-1.2, 6.8, 0.45, 0.45, 3.0, M.block);                             // pillar (wrap the cable round it)
  box(8.5, 5.5, 2.2, 1.2, 1.3, M.block);
  crate(10.6, 2.2, 1.0, 1.0, 1.0);
  box(-11.2, 1.6, 1.4, 2.6, 2.2, M.block);

  // ---- north side: the building with the power panel on its south face
  const BLD = { x: -3.6, z: -7.0, w: 6.4, d: 2.8, h: 2.9 };
  box(BLD.x, BLD.z, BLD.w, BLD.d, BLD.h, M.wall);
  const PX = -1.6, PZ = BLD.z + BLD.d / 2;                               // panel on the wall
  box(PX, PZ + 0.11, 0.62, 0.22, 0.78, null, { y: 0.85, player: false, cam: false, mesh: false });
  // the cabinet (props.js): its back on the wall, centred on the collider; the socket and the status lamp where
  // the plug goes and where the blinking lamp is
  // (the model's origin is on the wall behind the cabinet's centre, 1.24 m up: the socket at (0.12, -0.11), the
  // status lamp at (-0.14, 0.18). Its cabinet and door ('body') get the panel's glowing material, M.box.)
  const socketMesh = prepModel(models.panel);
  socketMesh.position.set(PX, 1.24, PZ);
  group.add(socketMesh);
  const lampMat = new THREE.MeshStandardMaterial({ color: 0x331111, emissive: 0xff2a2a, emissiveIntensity: 1.6 });
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 12), lampMat);
  lamp.position.set(PX - 0.14, 1.42, PZ + 0.23);
  group.add(lamp);
  const socket = { pos: new THREE.Vector3(PX + 0.12, 1.13, PZ + 0.27), normal: new THREE.Vector3(0, 0, 1) };
  // flood light on the building: comes on when the power is restored. Its model is a wall lamp's (housing + glowing
  // lens, see addLamp below); the spot light shines down from under its lens.
  const floodLight = new THREE.SpotLight(0xfff0c8, 0, 14, 1.0, 0.6, 1.2);
  floodLight.position.set(BLD.x, BLD.h - 0.25 - 0.12, PZ + 0.32);
  floodLight.target.position.set(BLD.x, 0, PZ + 3.2);
  group.add(floodLight, floodLight.target);

  box(5.4, -7.2, 3.6, 3.0, 2.4, M.block);
  crate(-9.4, -2.2, 1.0, 1.0, 1.0);
  crate(-10.3, -3.0, 0.8, 0.8, 0.7);
  box(1.8, -3.4, 2.6, 0.6, 0.95, M.block);
  box(10.4, -4.6, 1.2, 2.2, 1.6, M.block);

  // ---- collision queries
  const MARGIN = 0.35;
  // signed distance to the nearest rope collider + its outward normal (n is a 3-array). Only boxes within MARGIN
  // of the point are looked at; further away it returns a large number.
  function sdf(x, y, z, n) {
    let best = 1e9;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (!b.rope || x < b.x0 - MARGIN || x > b.x1 + MARGIN || z < b.z0 - MARGIN || z > b.z1 + MARGIN || y > b.y1 + MARGIN || y < b.y0 - MARGIN) continue;
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, cz = (b.z0 + b.z1) / 2;
      const px = x - cx, py = y - cy, pz = z - cz;
      const qx = Math.abs(px) - (b.x1 - b.x0) / 2, qy = Math.abs(py) - (b.y1 - b.y0) / 2, qz = Math.abs(pz) - (b.z1 - b.z0) / 2;
      const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
      const out = Math.hypot(ox, oy, oz);
      let d, nx = 0, ny = 0, nz = 0;
      if (out > 0) { d = out; nx = (ox / out) * Math.sign(px); ny = (oy / out) * Math.sign(py); nz = (oz / out) * Math.sign(pz); }
      else {
        d = Math.max(qx, qy, qz);
        if (qx >= qy && qx >= qz) nx = Math.sign(px) || 1; else if (qy >= qz) ny = Math.sign(py) || 1; else nz = Math.sign(pz) || 1;
      }
      if (d < best) { best = d; n[0] = nx; n[1] = ny; n[2] = nz; }
    }
    return best;
  }
  // push a circle (the character, XZ) out of every player collider. Returns true if it touched one.
  function resolveCircle(p, r) {
    let hit = false;
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (!b.player || b.y0 > 1.7) continue;
      const nx = Math.max(b.x0, Math.min(b.x1, p.x)), nz = Math.max(b.z0, Math.min(b.z1, p.z));
      let dx = p.x - nx, dz = p.z - nz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r) continue;
      hit = true;
      if (d2 > 1e-10) { const d = Math.sqrt(d2), k = (r - d) / d; p.x += dx * k; p.z += dz * k; }
      else { // centre inside the box: out through the nearest side
        const l = p.x - b.x0, rr = b.x1 - p.x, n = p.z - b.z0, f = b.z1 - p.z, m = Math.min(l, rr, n, f);
        if (m === l) p.x = b.x0 - r; else if (m === rr) p.x = b.x1 + r; else if (m === n) p.z = b.z0 - r; else p.z = b.z1 + r;
      }
    }
    return hit;
  }
  // how far a ray travels before it hits a camera collider (slab test), at most `max`
  function rayDist(o, d, max) {
    let best = max;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (!b.cam) continue;
      let t0 = 0, t1 = best, ok = true;
      for (const [oo, dd, lo, hi] of [[o.x, d.x, b.x0, b.x1], [o.y, d.y, b.y0, b.y1], [o.z, d.z, b.z0, b.z1]]) {
        if (Math.abs(dd) < 1e-8) { if (oo < lo || oo > hi) { ok = false; break; } continue; }
        let a = (lo - oo) / dd, c = (hi - oo) / dd;
        if (a > c) [a, c] = [c, a];
        t0 = Math.max(t0, a); t1 = Math.min(t1, c);
        if (t0 > t1) { ok = false; break; }
      }
      if (ok && t0 < best) best = t0;
    }
    return best;
  }

  // Is the straight line a -> b clear of every rope collider? (Boxes shrunk by `shrink`, so a line that only runs
  // along a face, or just past a corner, counts as clear.) Used to tell a corner the cable really goes round from
  // a surface it is merely lying against.
  function segFree(a, b, shrink = 0.04) {
    for (let i = 0; i < boxes.length; i++) {
      const bx = boxes[i];
      if (!bx.rope) continue;
      let t0 = 0, t1 = 1, hit = true;
      for (const [o, d, lo, hi] of [[a.x, b.x - a.x, bx.x0 + shrink, bx.x1 - shrink], [a.y, b.y - a.y, bx.y0 - 1, bx.y1 - shrink], [a.z, b.z - a.z, bx.z0 + shrink, bx.z1 - shrink]]) {
        if (lo >= hi) { hit = false; break; }
        if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) { hit = false; break; } continue; }
        let u = (lo - o) / d, v = (hi - o) / d;
        if (u > v) [u, v] = [v, u];
        t0 = Math.max(t0, u); t1 = Math.min(t1, v);
        if (t0 > t1) { hit = false; break; }
      }
      if (hit) return false;
    }
    return true;
  }

  // ---- the yard's lights: off until the cable is plugged in, then they come on one after another, outward from
  // the panel, each with a flicker, as if the power ran out along the wiring. Wall lamps on the perimeter (a housing,
  // a glowing lens and a light), and two lamp posts in the yard. Point lights without shadows; fewer on phones.
  const lamps = [];
  const housingMat = new THREE.MeshStandardMaterial({ color: 0x3a3f4c, metalness: 0.6, roughness: 0.45 });
  const lampGroups = []; // (the lamps' models: the options panel can stop them casting shadows)
  function addLamp(x, y, z, nx, nz, { post = false, light = true } = {}) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = Math.atan2(nx, nz); // (faces out of the wall, into the yard)
    const lensMat = new THREE.MeshStandardMaterial({ color: 0x2a2c33, emissive: 0xffe2a8, emissiveIntensity: 0, roughness: 0.4 });
    if (post) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, y, 10), housingMat);
      pole.position.y = -y / 2; pole.castShadow = true; g.add(pole);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.5), housingMat);
      arm.position.set(0, 0.02, 0.22); g.add(arm);
    } else {
      const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.32), housingMat);
      bracket.position.set(0, 0.06, 0.12); g.add(bracket);
    }
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.13, 0.3), housingMat);
    head.position.set(0, 0, post ? 0.48 : 0.3); head.castShadow = true; g.add(head);
    const lens = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.03, 0.22), lensMat);
    lens.position.set(0, -0.07, post ? 0.48 : 0.3); g.add(lens);
    let pl = null;
    if (light) {
      pl = new THREE.PointLight(0xffe0b0, 0, 11, 1.4);
      pl.position.set(0, -0.35, post ? 0.6 : 0.55); g.add(pl);
    }
    group.add(g); lampGroups.push(g);
    // (when it comes on: by its distance from the panel, so the lights run out across the yard)
    const delay = 0.25 + Math.hypot(x - PX, z - PZ) * 0.09;
    const L = { lensMat, pl, delay, k: 0 };
    lamps.push(L);
    return L;
  }
  // (the flood on the building: the same model and light (the glow on the wall round it), plus the spot on the
  // ground in front; it comes on first)
  const flood = addLamp(BLD.x, BLD.h - 0.25, PZ + 0.02, 0, 1);
  flood.delay = 0.05;
  const few = phone; // (fewer point lights on a phone)
  addLamp(-8, WH - 0.4, ZS - 0.02, 0, -1); addLamp(0, WH - 0.4, ZS - 0.02, 0, -1, { light: !few }); addLamp(8, WH - 0.4, ZS - 0.02, 0, -1);
  addLamp(-9, WH - 0.4, ZN + 0.02, 0, 1); addLamp(8, WH - 0.4, ZN + 0.02, 0, 1, { light: !few });
  addLamp(X - 0.02, WH - 0.4, 5, -1, 0); addLamp(X - 0.02, WH - 0.4, -5, -1, 0, { light: !few });
  addLamp(-X + 0.02, WH - 0.4, 5, 1, 0, { light: !few }); addLamp(-X + 0.02, WH - 0.4, -5, 1, 0);
  // (the posts stand at the edges of the yard, out of the way, and are solid: the player and the cable hit them)
  addLamp(-11.2, 3.6, 9.2, 1, -1, { post: true }); addLamp(10.6, 3.6, -8.6, -1, 1, { post: true, light: !few });
  box(-11.2, 9.2, 0.16, 0.16, 3.6, null, { cam: false, mesh: false }); box(10.6, -8.6, 0.16, 0.16, 3.6, null, { cam: false, mesh: false });

  // ---- the power panel's highlight: it shows where the cable has to go, until the power is on. Three layers:
  //  1. a glow shell over the panel (additive): a soft inner glow that pulses, bright glowing EDGES (a box's faces
  //     are flat, so the rim is from where on the face a point is, not from the normal), a brighter rim seen at a
  //     grazing angle, and a band of light sweeping across it; hot spots go toward white
  //  2. a halo on the wall round it: light bleeding out of the panel, fading with the distance from its edge
  //  3. a green point light (not on phones) that lights the wall and the ground in front, pulsing with it
  // When the power comes on it flares once and fades out.
  const GLOW = new THREE.Color(0x2bff6a);
  const PW = 0.62, PH = 0.78, PD = 0.22, PCY = 0.85 + PH / 2, PCZ = PZ + 0.11; // (the panel's box)
  const glowU = { uTime: { value: 0 }, uFade: { value: 1 }, uFlash: { value: 0 }, uColor: { value: GLOW } };
  const shellMat = new THREE.ShaderMaterial({
    uniforms: glowU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    vertexShader: /* glsl */`
      varying vec3 vBox; varying vec3 vN; varying vec3 vV;
      void main() {
        vBox = position / vec3(${(PW / 2 + 0.008).toFixed(4)}, ${(PH / 2 + 0.008).toFixed(4)}, ${(PD / 2 + 0.008).toFixed(4)}); // -1..1 across the box
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uFade, uFlash; uniform vec3 uColor;
      varying vec3 vBox; varying vec3 vN; varying vec3 vV;
      void main() {
        vec3 a = abs(vBox);
        // how near an edge of this face: the second largest of the three (the largest is the face's own axis, 1)
        float e = a.x + a.y + a.z - max(a.x, max(a.y, a.z)) - min(a.x, min(a.y, a.z));
        float rim = smoothstep(0.55, 1.0, e); rim *= rim;
        float edgeLine = smoothstep(0.8, 1.0, e); edgeLine *= edgeLine;
        float pulse = 0.5 - 0.5 * cos(uTime * 6.2832 / 1.4);
        float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0);
        // a band of light sweeping up across the panel, diagonally, every 2.2 s
        float s = fract(uTime / 2.2) * 3.2 - 1.1 - (vBox.y * 0.5 + vBox.x * 0.25);
        float band = exp(-s * s * 60.0);
        // (soft: a gentle fill, the edges glowing rather than burning, only a touch of white)
        float k = 0.1 + 0.14 * pulse + rim * (0.4 + 0.45 * pulse) + edgeLine * 0.3 + band * (0.3 + 0.2 * rim) + fres * 0.2;
        k *= uFade * (1.0 + 2.0 * uFlash);
        vec3 col = mix(uColor, vec3(0.85, 1.0, 0.9), clamp(rim * 0.25 + edgeLine * 0.2 + band * 0.2, 0.0, 0.5));
        gl_FragColor = vec4(col * k, clamp(k, 0.0, 1.0));
      }`,
  });
  const shell = new THREE.Mesh(new THREE.BoxGeometry(PW + 0.016, PH + 0.016, PD + 0.016), shellMat);
  shell.position.set(PX, PCY, PCZ); shell.renderOrder = 6;
  group.add(shell);
  // the halo on the wall (a plane just in front of it, much bigger than the panel)
  const HX = PW / 2 + 0.55, HY = PH / 2 + 0.55;
  const haloMat = new THREE.ShaderMaterial({
    uniforms: glowU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    vertexShader: /* glsl */`varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uFade, uFlash; uniform vec3 uColor; varying vec2 vP;
      void main() {
        vec2 q = max(abs(vP) - vec2(${(PW / 2).toFixed(4)}, ${(PH / 2).toFixed(4)}), 0.0); // (distance out from the panel's edge)
        float d = length(q), pulse = 0.5 - 0.5 * cos(uTime * 6.2832 / 1.4);
        float g = exp(-d / (0.12 + 0.05 * pulse)) * 0.32 + exp(-d / 0.35) * 0.16;
        g *= (0.55 + 0.45 * pulse) * uFade * (1.0 + 2.0 * uFlash) * smoothstep(0.55, 0.3, d);
        gl_FragColor = vec4(uColor * g, g);
      }`,
  });
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(2 * HX, 2 * HY), haloMat);
  halo.position.set(PX, PCY, PZ + 0.006); halo.renderOrder = 5;
  group.add(halo);
  const glowLight = few ? null : new THREE.PointLight(0x2bff6a, 0, 3.2, 1.6);
  if (glowLight) { glowLight.position.set(PX, PCY, PZ + 0.5); group.add(glowLight); }
  let glowFade = 1, glowFlash = 0;
  let glowEnabled = true; // (the settings panel can switch the whole highlight off: see setGlow)
  function updateGlow(dt, on) {
    if (on && glowFade > 0) { glowFlash = glowFade === 1 ? 1 : glowFlash; glowFade = Math.max(0, glowFade - dt / 0.9); } // (flares once, fades out)
    if (!on) { glowFade = 1; glowFlash = 0; }
    glowFlash = Math.max(0, glowFlash - dt * 2.2);
    glowU.uTime.value = blinkT; glowU.uFade.value = glowFade; glowU.uFlash.value = glowFlash;
    shell.visible = halo.visible = glowEnabled && glowFade > 0;
    const pulse = 0.5 - 0.5 * Math.cos((blinkT / 1.4) * Math.PI * 2);
    M.box.emissiveIntensity = glowEnabled ? 0.3 * pulse * glowFade : 0;
    if (glowLight) { glowLight.visible = glowEnabled; glowLight.intensity = (0.8 + 1.3 * pulse) * glowFade * (1 + 2 * glowFlash); }
  }

  // the power: 0 off, 1 on (eased). main.js brightens the whole scene with it.
  let power = 0, powerT = -1;
  // a light's level t seconds after the power came on: dark, two quick flickers, then on
  const lampLevel = (t, d) => {
    const u = t - d;
    if (u <= 0) return 0;
    if (u < 0.06) return 0.8; if (u < 0.14) return 0.05; if (u < 0.2) return 1; if (u < 0.3) return 0.25;
    return Math.min(1, 0.6 + (u - 0.3) * 2);
  };
  let blinkT = 0;
  function updateLights(dt) {
    if (powerT >= 0) powerT += dt;
    // (the panel's red light blinks while there is no power: on 0.45 s, off 0.45 s, with soft edges)
    blinkT += dt;
    if (powerT < 0) { const u = (blinkT % 0.9) / 0.9, b = Math.min(1, Math.max(0, Math.sin(u * Math.PI * 2) * 3 + 0.5)); lampMat.emissiveIntensity = 0.15 + 2.2 * b; }
    else lampMat.emissiveIntensity = 1.6;
    // the panel's highlight (see updateGlow), until it is powered
    updateGlow(dt, powerT >= 0);
    const on = powerT >= 0;
    power += ((on ? 1 : 0) - power) * Math.min(1, dt * (on ? 1.4 : 8));
    for (const L of lamps) {
      L.k = on ? lampLevel(powerT, L.delay) : 0;
      L.lensMat.emissiveIntensity = 3.2 * L.k;
      if (L.pl) L.pl.intensity = 9 * L.k;
    }
    // the flood on the building comes on first (its lens is one of the lamps above; the spot goes with it)
    floodLight.intensity = 60 * flood.k;
  }
  function setPower(on) {
    lampMat.emissive.set(on ? 0x38ff6a : 0xff2a2a);
    lampMat.color.set(on ? 0x113318 : 0x331111);
    if (on && powerT < 0) powerT = 0;
    if (!on) { powerT = -1; power = 0; updateLights(0); }
  }

  return {
    boxes, walls, group, anchor, socket, socketMesh, sdf, segFree, resolveCircle, rayDist, setPower, updateLights,
    parts: { fenceMat, linkMeshes, frameMesh, gen: genModel, panel: socketMesh, lamp, glow: [shell, halo], glowLight, lamps, lampGroups, floodLight }, // (for the ?perf test and the settings panel)
    setGlow(on) { glowEnabled = !!on; },
    get power() { return power; },
    spawn: { x: 0.4, z: 8.2, yaw: Math.PI },
    gate: { x: (GATE[0] + GATE[1]) / 2, z: 0 },
  };
}

// Chain-link fence: galvanised steel wire woven into diamonds, on a transparent ground. Tileable; one tile is
// FENCE_TILE metres square and holds two diamonds.
//  * the wires are round: a height field across each wire gives the normal map (light runs along them as on real
//    wire) and the albedo is darker toward the edges
//  * where two wires meet they hook round each other (as the zig-zag strands of real chain link do): above the
//    crossing one wire is on top, below it the other, with a small knot, and the wire underneath is shaded (AO)
//  * zinc colour with a little mottling along the wires and a few dull, slightly rusty patches
//  * the alpha has its own mipmaps that keep the wires' coverage (alpha-tested wires otherwise thin out and vanish
//    in the distance); the material uses alpha to coverage, so their edges are smooth
export const FENCE_TILE = 0.16;
function chainLinkTexture(renderer) {
  const S = 256, W = 0.04;            // texels per tile; the wire's half-thickness in tiles (0.04 x 0.16 m = 6.4 mm)
  const rnd = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
  const vnoise = (x, y, f) => { // value noise, tileable with period f
    const xi = Math.floor(x * f), yi = Math.floor(y * f), tx = x * f - xi, ty = y * f - yi;
    const a = rnd(xi % f, yi % f), b = rnd((xi + 1) % f, yi % f), c = rnd(xi % f, (yi + 1) % f), d = rnd((xi + 1) % f, (yi + 1) % f);
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  const H = new Float32Array(S * S), col = new Uint8Array(4 * S * S), px = 1 / S;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x + 0.5) / S, v = (y + 0.5) / S;
    // the two families of wires: u - v = k and u + v = k (distance across them, in tiles)
    const a = u - v, b = u + v, ka = Math.round(a), kb = Math.round(b);
    const dA = Math.abs(a - ka) / Math.SQRT2, dB = Math.abs(b - kb) / Math.SQRT2;
    // the nearest crossing, and which wire is on top here: the hook (above the crossing one, below it the other,
    // and every other crossing the other way round)
    const cv = (kb - ka) / 2, odd = ((ka + kb) % 2 + 2) % 2, top = (v > cv) !== (odd === 1) ? 0 : 1;
    let nearX = Math.max(0, 1 - Math.hypot(u - (ka + kb) / 2, v - cv) / (2.8 * W)); // 1 at the crossing
    nearX = nearX * nearX * (3 - 2 * nearX);
    // the knot: the wires are fatter where they bend round each other
    const w = W * (1 + 0.55 * nearX);
    const prof = (d, lift) => (d < w ? Math.sqrt(1 - (d / w) ** 2) * (w / W) + lift : -1);
    const hA = prof(dA, top === 0 ? 0.8 * nearX : 0), hB = prof(dB, top === 1 ? 0.8 * nearX : 0);
    const h = Math.max(hA, hB), onA = hA >= hB;
    const d = onA ? dA : dB;
    H[y * S + x] = Math.max(0, h);
    // coverage, anti-aliased over a texel
    const cov = Math.min(dA, dB) < w ? Math.min(1, (w - Math.min(dA, dB)) / px + 0.5) : Math.max(0, 0.5 - (Math.min(dA, dB) - w) / px);
    // the seam through the knot where the two hooks meet (the top wire changes there)
    const seam = 1 - 0.55 * nearX * Math.max(0, 1 - Math.abs(v - cv) / (0.45 * W));
    // colour: zinc, darker toward the wire's edges, the wire underneath in the shadow of the one on top,
    // mottled along the wire, some dull patches with a hint of rust
    const along = onA ? b : a;
    const mott = vnoise(along * 0.5 + 0.5, (onA ? ka : kb) * 0.37 + 0.5, 8) * 0.6 + vnoise(u, v, 32) * 0.4;
    const dull = Math.max(0, vnoise(u + 0.3, v + 0.7, 4) - 0.62) / 0.38;
    const under = (onA ? top === 1 : top === 0) ? 1 - 0.45 * nearX : 1;
    const edge = 0.5 + 0.5 * Math.sqrt(Math.max(0, 1 - (Math.min(d, w) / w) ** 2));
    const k = edge * under * seam * (0.7 + 0.45 * mott) * (1 - 0.35 * dull) * (0.92 + 0.16 * rnd(x, y));
    const o = 4 * (y * S + x);
    // (weathered zinc: a mid grey, a touch warm where it is dull)
    col[o] = Math.min(255, Math.round(255 * k * (0.6 + 0.12 * dull)));
    col[o + 1] = Math.min(255, Math.round(255 * k * (0.62 + 0.03 * dull)));
    col[o + 2] = Math.min(255, Math.round(255 * k * (0.65 - 0.08 * dull)));
    col[o + 3] = Math.round(255 * cov);
  }
  // normal map from the height field (H is in wire half-thicknesses: a texel step of dH is a slope of dH W S / 2
  // over the two texels). Row y of the data is v = y / S (DataTexture, no flip). Slopes capped: a round wire's
  // edge is vertical.
  const nrm = new Uint8Array(4 * S * S), st = (W * S) / 2;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const hx = THREE.MathUtils.clamp((H[y * S + ((x + 1) % S)] - H[y * S + ((x - 1 + S) % S)]) * st, -2.5, 2.5);
    const hy = THREE.MathUtils.clamp((H[((y + 1) % S) * S + x] - H[((y - 1 + S) % S) * S + x]) * st, -2.5, 2.5);
    const nx = -hx, ny = -hy, l = Math.hypot(nx, ny, 1), o = 4 * (y * S + x);
    nrm[o] = Math.round((nx / l * 0.5 + 0.5) * 255); nrm[o + 1] = Math.round((ny / l * 0.5 + 0.5) * 255);
    nrm[o + 2] = Math.round((1 / l * 0.5 + 0.5) * 255); nrm[o + 3] = 255;
  }
  // mipmaps for the colour map: a 2 x 2 average, then the alpha scaled so that as much of the tile is over the alpha
  // test (0.5) as at full size (Castano's coverage-preserving mipmaps)
  const covAt = (data, s) => { let c = 0; for (let i = 3; i < data.length; i += 4) if (data[i] * s >= 127.5) c++; return c / (data.length / 4); };
  const c0 = covAt(col, 1), mips = [{ data: col, width: S, height: S }];
  let src = col, sz = S, raw = new Float32Array(S * S); for (let i = 0; i < S * S; i++) raw[i] = col[4 * i + 3];
  while (sz > 1) {
    const n = sz >> 1, out = new Uint8Array(4 * n * n), rawN = new Float32Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const o = 4 * (y * n + x);
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) s += src[4 * ((2 * y + dy) * sz + 2 * x + dx) + c];
        out[o + c] = Math.round(s / 4);
      }
      rawN[y * n + x] = (raw[2 * y * sz + 2 * x] + raw[2 * y * sz + 2 * x + 1] + raw[(2 * y + 1) * sz + 2 * x] + raw[(2 * y + 1) * sz + 2 * x + 1]) / 4;
    }
    for (let i = 0; i < n * n; i++) out[4 * i + 3] = rawN[i];
    let lo = 1, hi = 16;
    for (let it = 0; it < 18; it++) { const m = (lo + hi) / 2; if (covAt(out, m) < c0) lo = m; else hi = m; }
    for (let i = 0; i < n * n; i++) out[4 * i + 3] = Math.min(255, Math.round(rawN[i] * hi));
    mips.push({ data: out, width: n, height: n });
    src = out; raw = rawN; sz = n;
  }
  const map = new THREE.DataTexture(col, S, S, THREE.RGBAFormat);
  map.mipmaps = mips;
  map.generateMipmaps = false;
  map.colorSpace = THREE.SRGBColorSpace;
  const normalMap = new THREE.DataTexture(nrm, S, S, THREE.RGBAFormat);
  normalMap.generateMipmaps = true;
  for (const t of [map, normalMap]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    t.flipY = false;
    t.needsUpdate = true;
  }
  return { map, normalMap };
}
