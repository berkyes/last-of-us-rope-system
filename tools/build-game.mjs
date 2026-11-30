// Build the CABLE GAME (index.html + src/game/main.js) into ONE self-contained HTML file: three.js and every module
// bundled and inlined, the character (assets/character.glb), the generator and panel models (assets/generator.glb,
// assets/panel.glb), the baked Mixamo clips (assets/anims.json) and the
// textures embedded as data. The file opens straight from disk (file://), offline, no server needed.
//
//   node tools/build-game.mjs [outFile]          default: rope_physic.html in the project folder
//
// Needs esbuild and three@0.169.0. Normally from this project's node_modules (`npm install`); if there is none it
// falls back to a sibling project that has them (../IK_Bones or ../Boolean, same versions), or to $ROPE_NODE_MODULES.
// (tools/build-single.mjs is the same thing for the rope LAB page, lab.html.)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(root, 'rope_physic.html'));
const rd = (p) => fs.readFileSync(path.join(root, p));

// --- where esbuild and three come from
const candidates = [process.env.ROPE_NODE_MODULES, path.join(root, 'node_modules'), path.join(root, '..', 'IK_Bones', 'node_modules'), path.join(root, '..', 'Boolean', 'node_modules')].filter(Boolean);
const nm = candidates.find((d) => fs.existsSync(path.join(d, 'esbuild', 'package.json')) && fs.existsSync(path.join(d, 'three', 'package.json')));
if (!nm) throw new Error('esbuild + three not found: run `npm install` in the project folder (or set ROPE_NODE_MODULES)');
const threeVer = JSON.parse(fs.readFileSync(path.join(nm, 'three', 'package.json'), 'utf8')).version;
if (threeVer !== '0.169.0') console.warn(`warning: three ${threeVer} in ${nm}, the game is written against 0.169.0`);
const esbuildPkg = JSON.parse(fs.readFileSync(path.join(nm, 'esbuild', 'package.json'), 'utf8'));
const esbuild = await import(pathToFileURL(path.join(nm, 'esbuild', esbuildPkg.main || 'lib/main.js')).href);

// --- 1) the assets as data
const b64 = (p, mime) => `data:${mime};base64,${rd(p).toString('base64')}`;
const EMB = {
  GLB: b64('assets/character.glb', 'model/gltf-binary'),
  GEN: b64('assets/generator.glb', 'model/gltf-binary'), // (the props made in Blender: assets/props.blend)
  PANEL: b64('assets/panel.glb', 'model/gltf-binary'),
  ANIMS: JSON.parse(rd('assets/anims.json').toString('utf8')),
};

// --- 2) copy src to a temp dir and point the asset loads at the embedded data
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rope-game-'));
fs.cpSync(path.join(root, 'src'), path.join(tmp, 'src'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'src', 'game', 'embedded.js'), ['GLB', 'GEN', 'PANEL', 'ANIMS'].map((k) => `export const ${k} = ${JSON.stringify(EMB[k])};\n`).join(''));
const mainPath = path.join(tmp, 'src', 'game', 'main.js');
let main = fs.readFileSync(mainPath, 'utf8');
const swaps = [
  [".loadAsync('assets/character.glb')", '.loadAsync(EMB.GLB)'],
  [".loadAsync('assets/generator.glb')", '.loadAsync(EMB.GEN)'],
  [".loadAsync('assets/panel.glb')", '.loadAsync(EMB.PANEL)'],
  ["fetch('assets/anims.json').then((r) => r.json())", 'Promise.resolve(EMB.ANIMS)'],
];
for (const [a, b] of swaps) {
  if (!main.includes(a)) throw new Error('asset load not found in src/game/main.js: ' + a);
  main = main.replace(a, b);
}
main = "import * as EMB from './embedded.js';\n" + main;
fs.writeFileSync(mainPath, main);

// --- 3) bundle (bare 'three' / 'three/addons/...' resolved from node_modules; ESM keeps top-level await)
const result = await esbuild.build({
  entryPoints: [mainPath],
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  write: false,
  nodePaths: [nm],
  alias: { 'three/addons': path.join(nm, 'three', 'examples', 'jsm') },
  legalComments: 'none',
  logLevel: 'warning',
});
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

// --- 4) inline into index.html: no import map, no external module, no link to the lab page (it is not in the file)
let html = rd('index.html').toString('utf8');
html = html.replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '');
html = html.replace(/\s*<a href="lab\.html"[^>]*>[^<]*<\/a>/, '');
const tag = '<script type="module" src="src/game/main.js"></script>';
if (!html.includes(tag)) throw new Error('the game script tag was not found in index.html');
html = html.replace(tag, () => `<script type="module">${js}</script>`);
fs.writeFileSync(out, html);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`wrote ${out} (${(fs.statSync(out).size / 1048576).toFixed(2)} MB; three ${threeVer} and esbuild ${esbuildPkg.version} from ${nm})`);
