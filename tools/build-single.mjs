// Build a single self-contained HTML file: all JS (incl. three.js) bundled + inlined, all textures embedded.
// usage: node tools/build-single.mjs [outFile]   (default: rope.html in the project folder)
// (same approach as Cloth_Sim / Smoke_Sim / Water_Sim)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(root, 'rope.html'));
const rd = (p) => fs.readFileSync(path.join(root, p));
const mime = (p) => ({ '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' })[path.extname(p).toLowerCase()];

// 1) every texture under assets/ as a data URI, keyed by the same relative path main.js asks for
const assets = {};
(function walk(dir) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(rel);
    else if (mime(rel)) assets[rel] = `data:${mime(rel)};base64,${rd(rel).toString('base64')}`;
  }
})('assets');

// 2) copy src to a temp dir and point the texture loads at the embedded data
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rope-'));
fs.cpSync(path.join(root, 'src'), path.join(tmp, 'src'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'src', 'embedded-assets.js'), `export const ASSETS = ${JSON.stringify(assets)};\n`);
const mainPath = path.join(tmp, 'src', 'main.js');
let main = fs.readFileSync(mainPath, 'utf8');
const swaps = [
  ['const tx = (f, srgb) => loader.loadAsync(f).then(', 'const tx = (f, srgb) => loader.loadAsync(EMB.ASSETS[f] ?? f).then('],
];
for (const [a, b] of swaps) {
  if (!main.includes(a)) throw new Error('asset load not found in main.js: ' + a);
  main = main.replace(a, b);
}
main = "import * as EMB from './embedded-assets.js';\n" + main;
fs.writeFileSync(mainPath, main);

// 3) bundle (three resolved from node_modules; ESM output keeps top-level await)
const result = await esbuild.build({
  entryPoints: [mainPath],
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  write: false,
  nodePaths: [path.join(root, 'node_modules')],
  legalComments: 'none',
  logLevel: 'warning',
});
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

// 4) inline into index.html (drop the CDN import map and the external module script)
let html = rd('lab.html').toString('utf8');
html = html.replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '');
const tag = '<script type="module" src="src/main.js"></script>';
// NOTE: builds the LAB only (lab.html + src/main.js); the cable puzzle has no single-file build yet
if (!html.includes(tag)) throw new Error('main.js script tag not found in index.html');
html = html.replace(tag, () => `<script type="module">${js}</script>`);
fs.writeFileSync(out, html);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`wrote ${out} (${(fs.statSync(out).size / 1048576).toFixed(2)} MB, ${Object.keys(assets).length} textures)`);
