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

const read = (...p) => fs.readFileSync(rel(...p), 'utf8');
const house = JSON.parse(read('data', 'house.json'));
const items = JSON.parse(read('data', 'items.json'));

// every file under assets/ goes to one of three places: the page itself (OBJ models and textures), bundles/deferred-<group>.js
// (.glb files, loaded after the house is shown, in parallel; each must stay well under GitHub's 100 MB file limit), or
// bundles/lazy-<group>.js (files used only by the items of one lazy group, items with data.lazy)

// model paths written in the source code (e.g. the armchair cuts the sofa by path) are always needed: they never go to a lazy file
const pinned = new Set();
(function scan(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) scan(f);
    else if (e.name.endsWith('.js')) for (const m of fs.readFileSync(f, 'utf8').matchAll(/models\/[\w\-\/]+\.(?:glb|obj)/g)) pinned.add(m[0]);
  }
})(rel('src'));

const itemsNaming = (text) => items.filter((d) => JSON.stringify(d).includes('"' + text)); // any field may name a file (model, leftModel...)
const only = (list) => { const g = new Set(list.map((d) => d.lazy || '')); return g.size === 1 ? [...g][0] : ''; };
// the lazy group of a file, or '' when it is always needed; companion files (mtl, textures) follow the model files of their folder
const lazyGroup = (key) => {
  if (pinned.has(key)) return '';
  const own = itemsNaming(key + '"');
  if (own.length) return only(own);
  const folder = !key.endsWith('.glb') && /^(models\/.+)\//.exec(key);
  return folder ? only(itemsNaming(folder[1] + '/')) : '';
};

// the always-needed glb models are split by kind into a few side files (by the file name); anything not listed goes to 'misc'
const DEFERRED_GROUPS = {
  doors: ['interior-door', 'embellished-front-door', 'window-curtain'],
  wc: ['sensia-wall-hung-toilet', 'trash-can', 'toilet-paper-holder', 'towel_rack', 'shower-cabin', 'drum-washing-machine'],
  beds: ['simple-bunk-bed', 'wooden-bunk-bed', 'white-bunk-bed', 'white-bed', 'messy-bed', 'unfolded-bed'],
};
// a processed model (models/glb/processed/) is named after its original, so it lands in the same group
const deferredGroup = (key) => { const name = path.posix.basename(key, '.glb'); return Object.keys(DEFERRED_GROUPS).find((g) => DEFERRED_GROUPS[g].some((n) => name.startsWith(n))) || 'misc'; };

const assets = {}, deferred = {}, lazyFiles = {};
const types = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.glb': 'model/gltf-binary' };
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { walk(full); continue; }
    const key = path.relative(rel('assets'), full).split(path.sep).join('/');
    const ext = path.extname(e.name).toLowerCase();
    // originals kept for reference (no item and no source file names them) are not packed into the page
    if (ext === '.glb' && !pinned.has(key) && !itemsNaming(key + '"').length) continue;
    const group = lazyGroup(key);
    const target = group ? (lazyFiles[group] ||= {}) : ext === '.glb' ? (deferred[deferredGroup(key)] ||= {}) : assets;
    target[key] = types[ext] ? `data:${types[ext]};base64,${fs.readFileSync(full).toString('base64')}` : fs.readFileSync(full, 'utf8');
  }
})(rel('assets'));

const safe = (s) => s.replace(/</g, '\\u003c');
const js = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

const page = read('src', 'page.html')
  .replace('__HOUSE__', () => safe(JSON.stringify(house)))
  .replace('__ITEMS__', () => safe(JSON.stringify(items)))
  .replace('__ASSETS__', () => safe(JSON.stringify(assets)))
  .replace('__BUNDLE__', () => 'window.__DEFERRED_FILES=' + JSON.stringify(Object.keys(deferred)) + ';' + js);

fs.writeFileSync(rel('index.html'), page);
fs.rmSync(rel('bundles'), { recursive: true, force: true }); // drop files of groups that no longer exist
fs.mkdirSync(rel('bundles'));
for (const [kind, groups] of [['deferred', deferred], ['lazy', lazyFiles]]) {
  for (const [g, files] of Object.entries(groups)) {
    const file = rel('bundles', kind + '-' + g + '.js');
    fs.writeFileSync(file, 'window.__' + kind.toUpperCase() + '_' + g + '=' + JSON.stringify(files) + ';');
    console.log(`bundles/${kind}-${g}.js: ${(fs.statSync(file).size / 1048576).toFixed(1)} MB, ${Object.keys(files).length} files`);
  }
}
console.log(`index.html: ${(page.length / 1048576).toFixed(1)} MB, ${items.length} items, ${Object.keys(assets).length} asset files`);
