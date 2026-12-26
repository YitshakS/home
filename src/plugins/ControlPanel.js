import GUI from 'lil-gui';
import { Plugin } from '../core/Plugin.js';

// The side panel (lil-gui) and the info box of the selected object. Other plugins add their own
// buttons through panel.folder(name) so this file doesn't need to know them.
export class ControlPanel extends Plugin {
  static id = 'panel';

  install() {
    const app = this.app;
    app.panel = this;
    this.gui = new GUI({ title: 'הבית', width: 200 });
    this.gui.close(); // the panel starts collapsed
    // any panel setting may change what is drawn; the alternatives merge by themselves when they are ready (App.setLazy)
    this.gui.onChange(({ controller }) => { if (!controller.domElement.closest('.alternatives')) app.invalidateMerge(); });
    this.gui.domElement.classList.add('rtl-gui');
    this.folders = new Map();

    const views = this.folder('תצוגה');
    const orbit = app.plugin('orbit');
    const walk = app.plugin('walk');
    // the walking entry is second in the list; it starts in the middle of the living room
    const entries = orbit ? Object.entries(orbit.views()) : [];
    const walkLabel = 'הליכה בבית (Esc ליציאה)';
    const addWalk = () => walk && views.add({ [walkLabel]: () => walk.enter({ x: 1090, z: 575, yaw: -Math.PI / 2 }) }, walkLabel);
    entries.forEach(([k, v], i) => {
      views.add({ [v.label]: () => orbit.view(k) }, v.label);
      if (i === 0) addWalk();
    });
    if (!entries.length) addWalk();

    const layers = { רהיטים: true, אנשים: true, קירות: true, חדרים: true, צללים: true, 'קווי מגרש': true, שלד: false };
    const lf = this.folder('שכבות');
    lf.domElement.classList.add('two-col');
    const setVis = (types, v) => { for (const it of app.items.values()) if (types(it.constructor.type)) it.object.visible = v; };
    lf.add(layers, 'רהיטים').onChange((v) => setVis((t) => t !== 'wall' && t !== 'room' && t !== 'person', v));
    lf.add(layers, 'אנשים').onChange((v) => setVis((t) => t === 'person', v));
    lf.add(layers, 'קירות').onChange((v) => setVis((t) => t === 'wall', v));
    lf.add(layers, 'חדרים').onChange((v) => setVis((t) => t === 'room', v));
    lf.add(layers, 'צללים').onChange((v) => { app.sun.castShadow = v; });
    lf.add(layers, 'קווי מגרש').onChange((v) => { app.lotLine.visible = v; });
    lf.add(layers, 'שלד').onChange((v) => app.world.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) m.wireframe = v;
    })).domElement.style.gridColumn = '2'; // the left column (the grid runs right to left)
    // optional parts that are not built (and whose files are not read) until the box is ticked
    const af = this.folder('אלטרנטיבות');
    af.domElement.classList.add('two-col', 'alternatives');
    const extras = [['ספות', 'sofas'], ['מיטות', 'beds'], ['דלתות', 'doors'], ['מדרגות ושירותים', 'stairs'], ['שולחנות מחשב', 'desks']];
    const extra = Object.fromEntries(extras.map(([label]) => [label, false]));
    for (const [label, group] of extras) {
      const ctrl = af.add(extra, label).onChange((v) => app.setLazy(group, v));
      if (group === 'stairs' || group === 'desks') ctrl.domElement.classList.add('wrap'); // a long label takes two lines
      // both two-line labels sit in the left column: stairs next to the doors, desks right under it
      if (group === 'stairs' || group === 'desks') { ctrl.domElement.style.gridColumn = '2'; ctrl.domElement.style.gridRow = group === 'stairs' ? '2' : '3'; }
    }
    lf.close();
    af.close();

    // floor colour category: shows one colour on every room (view only, the data keeps each room's own colour)
    const ff = this.folder('צבע רצפה');
    ff.domElement.classList.add('two-col');
    ff.domElement.classList.add('radio-folder');
    ff.close();
    const FLOORS = ['#CFCFCA', '#D0C8BA', '#D3D3D3', '#D8D4CD', '#EAE6DF', '#EFE8D8']; // by value, small to large; the last is the default (the corridor's)
    const rooms = () => [...app.items.values()].filter((it) => it.constructor.type === 'room' && !it.data.floorTexture);
    const paint = (c) => {
      for (const r of rooms()) r.object.traverse((o) => o.isMesh && o.material.color?.set(c));
      app.floorOverride = c; // the 2D plan reads it too
      app.plugin('plan')?.isOpen && app.plugin('plan').draw();
    };
    // one colour at a time (radio buttons): each row is painted in its own colour
    const pick = Object.fromEntries(FLOORS.map((c) => [c, c === FLOORS[FLOORS.length - 1]]));
    const radios = FLOORS.map((c) => {
      const hex = `⁦${c}⁩`; // keeps the # on the left of the code in the right-to-left panel
      const ctrl = ff.add(pick, c).name(hex).onChange((v) => {
        if (!v) { pick[c] = true; ctrl.updateDisplay(); return; } // the selected one stays selected
        for (const o of radios) if (o !== ctrl) { pick[o.property] = false; o.updateDisplay(); }
        paint(c);
      });
      ctrl.domElement.classList.add('radio');
      ctrl.domElement.querySelector('.name').style.background = c; // the colour sits behind the label only
      return ctrl;
    });
    app.on('loaded', () => paint(FLOORS[FLOORS.length - 1]));

    // info box + editable fields of the selected object
    this.info = document.createElement('div');
    this.info.className = 'info-box';
    this.info.hidden = true;
    document.body.appendChild(this.info);
    app.on('select', (it) => this.showSelected(it));
    app.on('change', ({ item } = {}) => { if (item && item === app.selected) this.showSelected(item, true); });
  }

  folder(name) {
    if (!this.folders.has(name)) this.folders.set(name, this.gui.addFolder(name));
    return this.folders.get(name);
  }

  showSelected(it, keepFields) {
    const app = this.app;
    if (!it) { this.info.hidden = true; this.sel?.destroy(); this.sel = null; return; }
    const dims = Object.entries(it.dimensions()).map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
    this.info.innerHTML = `<b>${it.name}</b><table>${dims}</table><small>מידות בס"מ</small>`;
    this.info.hidden = false;
    if (keepFields && this.sel) { this.sel.controllersRecursive().forEach((c) => c.updateDisplay()); return; }

    this.sel?.destroy();
    const f = (this.sel = this.gui.addFolder(`נבחר: ${it.name}`));
    const proxy = {};
    for (const [key, label, min, max, step] of it.constructor.editable) {
      Object.defineProperty(proxy, key, {
        get: () => (key in it && !(key in it.data) ? it[key] : it.data[key]) ?? 0,
        set: () => {},
      });
      f.add(proxy, key, min, max, step).name(label).onFinishChange(async (v) => {
        if (it.setField && (await it.setField(key, v))) return;
        if (key in it && !(key in it.data)) it[key] = v; else it.data[key] = v;
        await app.update(it);
      });
    }
    for (const key of ['color', 'frameColor', 'fabricColor', 'floorColor']) {
      if (typeof it.data[key] !== 'string') continue;
      const labels = { color: 'צבע', frameColor: 'צבע שלד', fabricColor: 'צבע ריפוד', floorColor: 'צבע רצפה' };
      f.addColor(it.data, key).name(labels[key]).onFinishChange(() => app.update(it));
    }
    if (it.constructor.type !== 'wall' && it.constructor.type !== 'room') {
      f.add({ 'שכפל': async () => { const d = structuredClone(it.data); delete d.id; d.x += 20; d.y += 20; app.select(await app.addItem(d)); } }, 'שכפל');
      f.add({ 'מחק': () => app.removeItem(it) }, 'מחק');
    }
    f.open();
  }
}
