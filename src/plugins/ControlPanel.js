import * as THREE from 'three';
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

    // the view menu (radio buttons): 2D or 3D, and under 3D the ways of looking around in it
    const views = this.folder('תצוגה');
    const orbit = app.plugin('orbit');
    const walk = app.plugin('walk');
    const plan = () => app.plugin('plan');
    const state = { plan: false, spot: null }; // spot: which of the 3D sub-views is on
    const items = [];
    const sync = () => {
      thick?.show(state.plan);
      dims?.show(!state.plan);
      applyDims();
      orbit?.heightBox.classList.toggle('off', state.plan || state.spot === 'walk'); // walking has its own eye height
      for (const r of items) {
        r.on[r.label] = r.checked();
        r.ctrl.updateDisplay();
        if (r.sub) r.ctrl.show(!state.plan);
      }
    };
    const radio = (label, checked, choose, sub) => {
      const on = { [label]: false };
      const ctrl = views.add(on, label);
      ctrl.onChange(() => { choose(); sync(); });
      ctrl.domElement.classList.add('radio');
      ctrl.domElement.style.justifyContent = 'flex-end'; // left-aligned (the panel is right to left)
      if (sub) ctrl.domElement.style.paddingLeft = '28px'; // set in under the 3D choice
      ctrl.domElement.querySelector('.name').style.color = '#eee'; // no colour behind these labels
      items.push({ label, on, ctrl, checked, sub });
    };
    const checkBox = (ctrl, indent) => {
      const el = ctrl.domElement;
      el.style.justifyContent = 'flex-end'; // box and label together at the left end of the row
      Object.assign(el.style, { paddingLeft: indent, gap: '6px' });
      Object.assign(el.querySelector('.name').style, { flex: '0 0 auto', width: 'auto' });
      Object.assign(el.querySelector('.widget').style, { flex: '0 0 auto', width: 'auto' });
      return ctrl;
    };
    let thick = null, dims = null;
    const opts = { 'מידות בלחיצה': false };
    // the sizes on click are a choice of the 3D view; the 2D plan never pops them up
    const applyDims = () => {
      const v = !state.plan && opts['מידות בלחיצה'];
      if (v === !!app.showDims) return;
      app.showDims = v;
      app.emit('select', app.selected); // the info box and the outline follow
    };
    const leave = () => { walk?.exit(); state.spot = null; };
    radio('תוכנית קומה (שרטוט דו מימד)', () => state.plan, () => { leave(); plan()?.open(); });
    // the walls coloured by their thickness: a choice of the 2D plan only
    const thickness = { 'עובי קירות': false };
    thick = checkBox(views.add(thickness, 'עובי קירות').onChange((v) => {
      if (plan()) { plan().showThickness = v; plan().draw(); }
    }), '28px');
    if (orbit) radio(orbit.views().overview.label, () => !state.plan, () => { state.spot = null; plan()?.close(); orbit.view('overview'); });
    // the camera height slider belongs to the 3D view: it sits here, under that choice
    const height = orbit?.heightBox;
    if (height) {
      height.classList.remove('collapsed');
      height.classList.add('in-menu');
      views.$children.appendChild(height);
    }
    const sub = (key, label, go) => radio(label, () => state.spot === key, () => { leave(); plan()?.close(); go(); state.spot = key; }, true);
    // walking starts in the middle of the living room
    if (walk) sub('walk', 'הליכה בבית (Esc ליציאה)', () => walk.enter({ x: 1090, z: 575, yaw: -Math.PI / 2 }));
    app.on('plan-view', (is2d) => { state.plan = is2d; if (is2d) state.spot = null; sync(); });
    app.on('walk', (on) => { if (on) state.spot = 'walk'; else if (state.spot === 'walk') state.spot = null; sync(); });
    state.plan = !!plan()?.isOpen;

    // a click on an object shows its size (and its editable fields) only when this is ticked
    dims = checkBox(views.add(opts, 'מידות בלחיצה').onChange(applyDims), '7px'); // in line with the check boxes of the left column of the layers
    sync();

    const layers = { רהיטים: true, אנשים: true, קירות: true, חדרים: true, צללים: true, 'קווי מגרש': true, שלד: false };
    const lf = this.folder('שכבות');
    lf.domElement.classList.add('two-col');
    const setVis = (types, v) => { for (const it of app.items.values()) if (types(it.constructor.type)) it.object.visible = v; };
    lf.add(layers, 'רהיטים').onChange((v) => setVis((t) => t !== 'wall' && t !== 'room' && t !== 'person', v));
    lf.add(layers, 'אנשים').onChange((v) => setVis((t) => t === 'person', v));
    lf.add(layers, 'קירות').onChange((v) => this.seeThroughWalls(!v)); // unticked: not gone, only see-through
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
        ctrl.domElement.style.justifyContent = 'flex-end'; // left-aligned (the panel is right to left)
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

  // the walls (and the parts that build them: pillars, door frames, the bulge of the ceiling) as glass with their
  // outlines, so the sizes of the rooms stay readable and what is inside them is seen
  seeThroughWalls(on) {
    this.glaze(on ? [...this.app.items.values()].filter(isWallPart) : []);
  }

  toggleGlass(it) {
    if (!isWallPart(it)) return;
    const set = new Set(this.glass?.keys());
    // the parts of one wall (marked with the same `glass` name) turn together
    const parts = it.data.glass ? [...this.app.items.values()].filter((o) => o.data.glass === it.data.glass) : [it];
    const was = set.has(it);
    for (const p of parts) if (was) set.delete(p); else set.add(p);
    this.glaze([...set]);
  }

  // make exactly these items glass; the others get their own materials back
  glaze(list) {
    const app = this.app, glass = (this.glass ||= new Map()), wanted = new Set(list);
    const gone = [...glass.keys()].filter((it) => !wanted.has(it)), added = list.filter((it) => !glass.has(it));
    if (!gone.length && !added.length) return;
    app.dropMerge(); // the originals are on show again before they are changed
    for (const it of gone) { glass.get(it).forEach((undo) => undo()); glass.delete(it); }
    this.glassLine ||= new THREE.LineBasicMaterial({ color: 0x55554f });
    for (const it of added) {
      const undo = [], meshes = [];
      it.object.traverse((o) => o.isMesh && meshes.push(o));
      for (const o of meshes) {
        const was = o.material, shadow = o.castShadow;
        const thin = [].concat(was).map((m) => Object.assign(m.clone(), { transparent: true, opacity: 0.08, depthWrite: false }));
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 30), this.glassLine);
        o.material = Array.isArray(was) ? thin : thin[0];
        o.castShadow = false;
        o.add(edges);
        undo.push(() => { o.material = was; o.castShadow = shadow; o.remove(edges); edges.geometry.dispose(); thin.forEach((m) => m.dispose()); });
      }
      glass.set(it, undo);
    }
    app.invalidateMerge();
  }

  folder(name) {
    if (!this.folders.has(name)) this.folders.set(name, this.gui.addFolder(name));
    return this.folders.get(name);
  }

  showSelected(it, keepFields) {
    const app = this.app;
    if (!it || !app.showDims) { this.info.hidden = true; this.sel?.destroy(); this.sel = null; return; }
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

function isWallPart(it) {
  return !it.data.planOnly && (it.constructor.type === 'wall' || it.data.wallPart || /קיר|תקרת|משקוף|^עמוד/.test(it.data.name || ''));
}
