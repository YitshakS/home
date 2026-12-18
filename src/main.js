// Entry point: which object classes exist and which features are switched on.
// Add or remove a line here to add or remove a class / feature.
import { App } from './core/App.js';
import { setAssets, addAssets } from './core/assets.js';

import './structure/Wall.js';
import './structure/Room.js';
import './items/ModelItem.js';
import './items/BarStool.js';
import './items/BarStoolV1.js';
import './items/Countertop.js';
import './items/CrossBrace.js';
import './items/Vanity.js';
import './items/Plaque.js';
import './items/Armchair.js';
import './items/Label.js';
import './items/Light.js';
import './items/WallHungToilet.js';
import './items/PersonItem.js';
import './items/JewishBed.js';
import './items/MissingItem.js';

import { OrbitView } from './plugins/OrbitView.js';
import { WalkMode } from './plugins/WalkMode.js';
import { DoorToggle } from './plugins/DoorToggle.js';
import { ControlPanel } from './plugins/ControlPanel.js';
import { Selection3D } from './plugins/Selection3D.js';
import { PlanView2D } from './plugins/PlanView2D.js';
import { Exporter } from './plugins/Exporter.js';
import { Persistence } from './plugins/Persistence.js';

const json = (id) => JSON.parse(document.getElementById(id).textContent);

// the page as it was delivered, so "save" can write it back with new data
window.__ORIGINAL_HTML__ = '<!doctype html>\n' + document.documentElement.outerHTML;

async function main() {
  setAssets(json('assets-data'));
  const app = new App(document.getElementById('app'));
  window.app = app; // handy in the browser console

  // order matters only where a plugin uses another one's buttons/views
  app.use(OrbitView);
  app.use(WalkMode);
  app.use(DoorToggle);
  app.use(ControlPanel);
  app.use(Selection3D);
  app.use(PlanView2D);
  app.use(Exporter);
  app.use(Persistence);

  await app.load(json('house-data'), json('items-data'));
  document.getElementById('loading')?.remove();

  // the glTF models (downloaded ones) live in a side file next to index.html: load it, then build their items
  // (several side files, loaded in parallel: deferred-<group>.js, listed in the page by the build)
  const loadSide = async () => {
    const files = (window.__DEFERRED_FILES || []);
    await Promise.all(files.map((name) => new Promise((done) => {
      const s = document.createElement('script');
      s.src = 'deferred-' + name + '.js';
      s.onload = () => { addAssets(window['__DEFERRED_' + name]); done(); };
      s.onerror = () => { console.warn('deferred-' + name + '.js not found next to index.html: some downloaded models are missing'); done(); };
      document.head.appendChild(s);
    })));
    await app.loadDeferred();
  };

  if (location.hash === '#selftest') { await loadSide(); (await import('./selftest.js')).selftest(app); return; }

  // test hook: "#snap-<view>" renders one frame and freezes it as an image (for headless screenshots)
  const snap = /^#snap-?(\w*)/.exec(location.hash);
  if (snap) {
    await loadSide();
    await new Promise((r) => setTimeout(r, 3000)); // let textures finish decoding
    if (snap[1] === 'plan') app.plugin('plan').open();
    else if (snap[1]) app.plugin('orbit').view(snap[1]);
    app.renderFrame();
    const img = new Image();
    img.src = app.renderer.domElement.toDataURL('image/png');
    img.className = 'snap';
    document.getElementById('app').appendChild(img);
    document.title = 'ready';
  } else {
    app.start();
    app.plugin('plan').open(); // the default view is the 2D floor plan, first in the view list
    requestAnimationFrame(() => requestAnimationFrame(loadSide)); // the house is on screen first, the downloaded models follow
  }
}

main().catch((e) => {
  const d = document.getElementById('loading');
  if (d) d.textContent = 'שגיאה בטעינה: ' + e.message;
  console.error(e);
});
