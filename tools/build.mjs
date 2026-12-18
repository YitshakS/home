// Packs everything into one self-contained page: index.html (opens with a double click, works offline).
// usage: npm run build
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (...p) => path.join(ROOT, ...p);

const bundle = await esbuild.build({
  entryPoints: [rel('src', 'main.js')],
  bundle: true, format: 'iife', minify: true, write: false, target: 'es2022', charset: 'utf8',
});

// every file under assets/ : text files as text, images as data URLs
const assets = {}, deferred = {}, lazyFiles = {}; // .glb files go to the deferred-<group>.js files (loaded after the house is shown, in parallel; each must stay well under GitHub's 100 MB file limit); lazyFiles[group] = glTF models used only by that lazy group (items with data.lazy), written to lazy-<group>.js
// which glb is used by which kind of item: a glb used only by items of one lazy group leaves the main side file
const itemsAll = JSON.parse(fs.readFileSync(rel('data', 'items.json'), 'utf8'));
const only = (list) => { const g = new Set(list.map((d) => d.lazy || '')); return g.size === 1 && [...g][0] ? [...g][0] : ''; };
// a model file (glb or obj) goes to a lazy file when every item that uses it is lazy in the same group; its companion files (mtl, textures) follow the model files of their folder
// model paths written in the source code (e.g. the Jewish bed loads unfolded-bed-v1 by path) are always needed: they never go to a lazy file
const pinned = new Set();
(function scan(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) scan(f); else if (e.name.endsWith('.js')) for (const m of fs.readFileSync(f, 'utf8').matchAll(/models\/\d+\/[\w.\-]+/g)) pinned.add(m[0]); } })(rel('src'));
const glbGroup = (key) => {
  if (pinned.has(key)) return '';
  const own = itemsAll.filter((d) => JSON.stringify(d).includes('"' + key + '"')); // any field that names the file (model, leftModel...)
  if (own.length) return only(own);
  const m = /^(models\/[^/]+)\//.exec(key);
  return m ? only(itemsAll.filter((d) => JSON.stringify(d).includes('"' + m[1] + '/'))) : '';
};
// the always-needed glb models are split by kind into a few side files (by the models/<number>/ folder); anything not listed goes to 'misc'
const DEFERRED_GROUPS = {
  doors: ['3004', '3020', '3010'],        // interior door, front door, window curtain
  wc: ['3001', '3002', '3003', '3007', '3044', '3045'],   // toilet, trash can, toilet paper, towel rack, shower cabin
  beds: ['3030', '3031', '3032'],         // bunk beds, the Jewish bed
};
const deferredGroup = (key) => { const n = /^models\/(\d+)\//.exec(key)?.[1]; return Object.keys(DEFERRED_GROUPS).find((g) => DEFERRED_GROUPS[g].includes(n)) || 'misc'; };
const types = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.glb': 'model/gltf-binary' };
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { walk(full); continue; }
    const key = path.relative(rel('assets'), full).split(path.sep).join('/');
    const ext = path.extname(e.name).toLowerCase();
    (glbGroup(key) ? (lazyFiles[glbGroup(key)] ||= {}) : ext === '.glb' ? (deferred[deferredGroup(key)] ||= {}) : assets)[key] = types[ext] ? `data:${types[ext]};base64,${fs.readFileSync(full).toString('base64')}` : fs.readFileSync(full, 'utf8');
  }
})(rel('assets'));

const safe = (s) => s.replace(/</g, '\\u003c');
const house = JSON.parse(fs.readFileSync(rel('data', 'house.json'), 'utf8'));
const items = JSON.parse(fs.readFileSync(rel('data', 'items.json'), 'utf8'));
const js = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

const page = fs.readFileSync(rel('src', 'page.html'), 'utf8')
  .replace('__HOUSE__', () => safe(JSON.stringify(house)))
  .replace('__ITEMS__', () => safe(JSON.stringify(items)))
  .replace('__ASSETS__', () => safe(JSON.stringify(assets)))
  .replace('__BUNDLE__', () => 'window.__DEFERRED_FILES=' + JSON.stringify(Object.keys(deferred)) + ';' + js);

fs.writeFileSync(rel('index.html'), page);
for (const old of fs.readdirSync(ROOT)) if (/^deferred-.*\.js$/.test(old)) fs.unlinkSync(rel(old)); // drop files of groups that no longer exist
for (const [g, files] of Object.entries(deferred)) {
  fs.writeFileSync(rel('deferred-' + g + '.js'), 'window.__DEFERRED_' + g + '=' + JSON.stringify(files) + ';');
  console.log(`deferred-${g}.js: ${(fs.statSync(rel('deferred-' + g + '.js')).size / 1048576).toFixed(1)} MB, ${Object.keys(files).length} files`);
}
for (const [g, files] of Object.entries(lazyFiles)) {
  fs.writeFileSync(rel('lazy-' + g + '.js'), 'window.__LAZY_' + g + '=' + JSON.stringify(files) + ';');
  console.log(`lazy-${g}.js: ${(fs.statSync(rel('lazy-' + g + '.js')).size / 1048576).toFixed(1)} MB, ${Object.keys(files).length} files`);
}
console.log(`index.html: ${(page.length / 1048576).toFixed(1)} MB, ${items.length} items, ${Object.keys(assets).length} asset files`);
