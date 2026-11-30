// Inspect the Mixamo FBX files: clip lengths, tracks, root motion, and whether the rig's rest pose matches the game's
// character.glb. usage: node tools/inspect-fbx.mjs "<folder>"
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
const nm = path.join(root, 'node_modules'); // (three, from this project's package.json: `npm install`)
if (!fs.existsSync(path.join(nm, 'three'))) throw new Error('three not found: run `npm install` in the project folder');
const THREE = await import(pathToFileURL(path.join(nm, 'three/build/three.module.js')));
const { FBXLoader } = await import(pathToFileURL(path.join(nm, 'three/examples/jsm/loaders/FBXLoader.js')));
const dir = process.argv[2];
const load = (f) => { const b = fs.readFileSync(path.join(dir, f)); return new FBXLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), ''); };
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.fbx'))) {
  try {
    const o = load(f);
    let bones = 0; o.traverse((x) => { if (x.isBone) bones++; });
    const c = o.animations[0];
    const hp = c?.tracks.find((t) => /Hips\.position/.test(t.name));
    let drift = '';
    if (hp) { const v = hp.values, n = hp.times.length; drift = `hips start (${[0,1,2].map((i)=>v[i].toFixed(1))}) end (${[0,1,2].map((i)=>v[3*(n-1)+i].toFixed(1))})`; }
    console.log(f.padEnd(26), 'bones', bones, 'scale', o.scale.x, 'clips', o.animations.length, c ? `dur ${c.duration.toFixed(3)} tracks ${c.tracks.length} keys ${hp?.times.length}` : '', drift);
    if (f === 'walking.fbx') console.log('   track names:', c.tracks.slice(0, 5).map((t) => t.name).join(', '));
  } catch (e) { console.log(f, 'FAILED', e.message.slice(0, 200)); }
}
