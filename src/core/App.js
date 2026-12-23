import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { registry } from './registry.js';
import { assetURL, addAssets } from './assets.js';

// Owns the renderer, the scene and the list of items. It only knows the Item and Plugin
// interfaces; every concrete kind of object and every feature is registered from outside.
export class App extends EventTarget {
  constructor(container) {
    super();
    this.container = container;
    this.items = new Map();          // id -> Item (walls, rooms, furniture)
    this.house = null;               // structure data that isn't an item (lot, notes, dimensions...)
    this.plugins = new Map();
    this.frameHooks = new Set();
    this.selected = null;

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }));
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.9;
    container.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 5, 60000);
    this.world = new THREE.Group();   // everything built from data lives here
    this.scene.add(this.world);
    this.helpers = new THREE.Group(); // selection boxes, measure lines... (never exported)
    this.scene.add(this.helpers);

    const pm = new THREE.PMREMGenerator(r);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.35;
    // what glossy glTF parts of items with data.gloss reflect (chrome, lamp reflectors, car paint): a bright sky over a sandy ground with a sun spot,
    // like a model viewer's studio. Only those items use it (see ModelItem), so the soft light of the house and every other model stays as it is
    const sky = new THREE.Scene();
    sky.add(new THREE.Mesh(new THREE.SphereGeometry(50, 48, 24), new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: 'varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: `varying vec3 p; void main(){
        float h = p.y;
        vec3 up = mix(vec3(.85,.88,.92), vec3(.22,.45,.85), smoothstep(0., .7, h));
        vec3 down = mix(vec3(.85,.66,.42), vec3(.22,.15,.10), smoothstep(0., -.5, h));
        vec3 c = h > 0. ? up : down;
        c += smoothstep(.96, .995, dot(p, normalize(vec3(-.5,.6,.6)))) * vec3(6., 5.5, 4.5);
        gl_FragColor = vec4(c, 1.); }`,
    })));
    this.glossEnv = pm.fromScene(sky, 0.02).texture;

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  // ---------- plugins ----------
  use(PluginClass) {
    const p = new PluginClass(this);
    this.plugins.set(PluginClass.id, p);
    p.install();
    return p;
  }
  plugin(id) { return this.plugins.get(id); }

  onFrame(fn) { this.frameHooks.add(fn); return () => this.frameHooks.delete(fn); }
  emit(name, detail) { if (name === 'change') this.invalidateMerge(); this.dispatchEvent(new CustomEvent(name, { detail })); }
  on(name, fn) { this.addEventListener(name, (e) => fn(e.detail)); }

  // ---------- data ----------
  async load(house, items) {
    this.house = house;
    if (!this.sun) this.buildEnvironment();
    this.lazyData = {}; this.lazyOn = new Set();
    const lazyAdd = (d) => { if (!d.lazy) return true; (this.lazyData[d.lazy] ||= []).push(d); return false; }; // data.lazy: not built until its panel check-box is ticked
    const structure = [
      ...house.rooms.map((r) => ({ ...r, type: 'room' })),
      ...house.walls.map((w) => ({ ...w, type: 'wall' })),
    ].filter(lazyAdd);
    items = items.filter(lazyAdd); // lazy items ('stairs', 'sofas'...) are not built at all: a panel check-box loads them (and their side file) on demand
    const later = (d) => /\.(glb|gltf)$/i.test(d.model || '') || d.type === 'armchair'; // these need the side file
    this.pending = items.filter(later);
    this.pendingPlan = [...this.pending]; // the 2D plan shows these as plain rectangles until their models are built
    items = items.filter((d) => !later(d));
    const all = [...structure, ...items];
    const created = all.map((d) => this.createItem(d));
    // furniture first: walls need to know where the doors and windows are
    const order = (it) => (it.constructor.type === 'wall' ? 1 : 0);
    for (const it of created.sort((a, b) => order(a) - order(b))) await it.rebuild();
    this.mergeStatic();
    this.emit('loaded');
  }

  // build the items that wait for the side file, one by one so the page stays responsive; walls are rebuilt afterwards (door and window openings)
  async loadDeferred() {
    const list = (this.pending || []).splice(0);
    // all at once: the models load (fetch, decode) in parallel, and each distinct model is read only once (cached)
    await Promise.all(list.map(async (d) => {
      try { await this.createItem(d).rebuild(); } catch (e) { console.error('could not build', d.name, e); } // one broken item must not stop the others
    }));
    for (const it of [...this.items.values()]) if (it.constructor.type === 'wall') await it.rebuild();
    this.invalidateMerge(300);
  }

  // build or remove the items of one lazy group; the side file lazy-<group>.js (its glTF models) is loaded the first time
  async setLazy(group, on) {
    const list = this.lazyData?.[group] || [];
    const token = (this.lazyToken ||= {})[group] = {}; // a newer call (e.g. the check-box switched back) makes an older, still loading call stop
    const cache = (this.lazyCache ||= {})[group] ||= new Map(); // switched off: the built items are kept here (out of the scene and the item list), so switching on again is instant
    const remove = () => { for (const d of list) { const it = this.items.get(d.id); if (it) { this.world.remove(it.object); this.items.delete(it.id); cache.set(it.id, it); if (this.selected === it) this.select(null); } } };
    if (on) {
      if (!window['__LAZY_' + group]) await new Promise((done) => {
        const s = document.createElement('script');
        s.src = 'lazy-' + group + '.js';
        s.onload = done;
        s.onerror = () => { console.warn('lazy-' + group + '.js not found next to index.html'); done(); };
        document.head.appendChild(s);
      });
      if (window['__LAZY_' + group]) addAssets(window['__LAZY_' + group]);
      if (this.lazyToken[group] !== token) return; // cancelled while the file was loading
      this.lazyOn.add(group);
      for (const d of list) {
        if (this.lazyToken[group] !== token) break;
        const kept = cache.get(d.id);
        if (kept) { cache.delete(d.id); this.items.set(kept.id, kept); this.world.add(kept.object); continue; } // already built: no waiting between items
        if (!this.items.has(d.id)) await this.createItem(d).rebuild();
        await new Promise((r) => setTimeout(r, 0)); // let the page draw between the items that are built now
      }
      if (this.lazyToken[group] !== token) { if (!this.lazyOn.has(group)) remove(); return; } // cancelled: drop the item that was being built; a newer "on" call finishes the job
      await this.rebuildWalls();
    } else {
      this.lazyOn.delete(group);
      remove();
      await this.rebuildWalls();
    }
    this.invalidateMerge(300);
    this.emit('change', {});
  }

  // replace everything (used by undo); camera and panels stay as they are
  async reload(house, items) {
    clearTimeout(this.mergeTimer);
    this.dropMerge();
    for (const it of [...this.items.values()]) { it.clear(); this.world.remove(it.object); }
    this.items.clear();
    for (const m of Object.values(this.lazyCache || {})) for (const it of m.values()) it.clear(); // the kept (switched-off) lazy items go too
    this.lazyCache = {};
    const sel = this.selected?.id;
    this.selected = null;
    const lazyWas = [...(this.lazyOn || [])];
    await this.load(house, items);
    await this.loadDeferred();
    for (const g of lazyWas) await this.setLazy(g, true);
    this.select(sel ? this.items.get(sel) || null : null);
    this.emit('change', {});
  }

  createItem(data) {
    const Cls = registry.get(data.type) || registry.get('missing');
    if (!data.id) data.id = crypto.randomUUID();
    const it = new Cls(this, data);
    this.items.set(it.id, it);
    this.world.add(it.object);
    return it;
  }

  async addItem(data) {
    const it = this.createItem(data);
    await it.rebuild();
    this.emit('change', { item: it });
    return it;
  }

  removeItem(it) {
    it.clear();
    this.world.remove(it.object);
    this.items.delete(it.id);
    if (this.selected === it) this.select(null);
    if (it.data.opening) this.rebuildWalls();
    this.emit('change', { item: it, removed: true });
  }

  byType(type) { return [...this.items.values()].filter((i) => i.constructor.type === type); }
  get walls() { return this.byType('wall'); }
  get rooms() { return this.byType('room'); }
  get furniture() { return [...this.items.values()].filter((i) => !['wall', 'room'].includes(i.constructor.type)); }

  // call after changing an item's data
  async update(it, { rebuild = true } = {}) {
    if (rebuild) await it.rebuild(); else it.place();
    if (it.data.opening || it.constructor.type === 'wall') await this.rebuildWalls();
    this.emit('change', { item: it });
  }

  async rebuildWalls() { for (const w of this.walls) await w.rebuild(); }

  select(it) {
    this.selected = it;
    this.emit('select', it);
  }

  serialize() {
    const structureTypes = ['wall', 'room'];
    const strip = (d) => { const { type, ...rest } = d; return rest; };
    const house = {
      ...this.house,
      rooms: this.rooms.map((r) => strip(r.data)),
      walls: this.walls.map((w) => strip(w.data)),
    };
    const items = [...this.items.values()].filter((i) => !structureTypes.includes(i.constructor.type)).map((i) => i.data);
    for (const list of Object.values(this.lazyData || {})) for (const d of list) { // lazy items that are not built now are still part of the data
      if (this.items.has(d.id)) continue;
      if (d.type === 'wall') house.walls.push(strip(d)); else if (d.type === 'room') house.rooms.push(strip(d)); else items.push(d);
    }
    return { house, items };
  }

  // ---------- scene ----------
  buildEnvironment() {
    const env = this.house.environment || {};
    this.scene.background = new THREE.Color(env.skyColor || '#cce4fc');

    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8f7a, 1.1);
    this.scene.add(hemi);
    const sun = (this.sun = new THREE.DirectionalLight(0xfff4e5, 2.2));
    const c = this.houseCenter();
    sun.position.set(c.x - 900, 1800, c.z - 1200);
    sun.target.position.copy(c);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    const sc = sun.shadow.camera;
    const half = this.houseHalfSpan();
    sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.near = 100; sc.far = 5000;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.6;
    this.scene.add(sun, sun.target);

    // ground: grass all around, the lot itself is the same grass
    const tex = env.groundTexture;
    const mat = new THREE.MeshStandardMaterial({ color: tex ? 0xffffff : env.groundColor || '#a8a8a8', roughness: 1 });
    if (tex) {
      const t = new THREE.TextureLoader().load(assetURL(tex.image));
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.SRGBColorSpace;
      t.repeat.set(8000 / tex.width, 8000 / tex.height);
      mat.map = t;
    }
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000), mat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(c.x, -1, c.z);
    ground.receiveShadow = true;
    ground.name = 'ground';
    this.scene.add(ground);
    this.ground = ground;

    // lot boundary as a thin line on the grass
    const line = new THREE.Group();
    for (const lot of this.lots) {
      const pts = lot.points.map(([x, y]) => new THREE.Vector3(x, 0.3, y));
      line.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffffff })));
    }
    line.name = 'lot-boundary';
    this.scene.add(line);
    this.lotLine = line;
  }

  // the main lot and any further lots (house.extraLots: [{name, points}])
  get lots() { return [this.house.lot, ...(this.house.extraLots || [])]; }

  // half the span of the walls (cm) plus a margin: how far from the centre the sun's shadows must reach
  houseHalfSpan() {
    if (!this.house) return 1400;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const w of this.house.walls) for (const [x, y] of [w.start, w.end]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return Math.max(1400, Math.max(x1 - x0, y1 - y0) / 2 + 300);
  }

  houseCenter() {
    if (!this.house) return new THREE.Vector3();
    const ws = this.house.walls;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const w of ws) for (const [x, y] of [w.start, w.end]) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return new THREE.Vector3((x0 + x1) / 2, 0, (y0 + y1) / 2);
  }

  resize() {
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.emit('resize', { w, h });
  }

  // ---------- render cache: merge the static meshes ----------
  // The model parts are thousands of small meshes (one draw call each). For drawing, the static ones are merged into one mesh per material;
  // the originals stay in the world (picking, editing, layers) but move to layer 1, which the camera does not draw.
  // Anything that changes the scene drops the cache (invalidateMerge); it is rebuilt a moment later.
  mergeStatic() {
    this.dropMerge();
    this.world.updateMatrixWorld(true);
    const NO_MERGE = new Set(['person', 'vanity', 'jewish-bed']);
    const groups = new Map(), used = [], v = new THREE.Vector3(), nm = new THREE.Matrix3();
    for (const it of this.items.values()) {
      if (it.hinges?.length || it.lid || it.door || NO_MERGE.has(it.constructor.type)) continue;
      it.object.traverse((o) => {
        if (!o.isMesh || o.isSkinnedMesh || o.isInstancedMesh || Array.isArray(o.material)) return;
        const g = o.geometry, m = o.material;
        if (!g?.attributes.position || !g.attributes.normal || g.groups.length > 1) return;
        if (m.transparent || m.opacity < 1 || m.vertexColors || m.aoMap || m.lightMap || m.alphaMap || m.displacementMap) return;
        for (let q = o; q && q !== it.object.parent; q = q.parent) if (!q.visible) return;
        const key = [m.type, m.color?.getHex(), m.map?.uuid, m.normalMap?.uuid, m.bumpMap?.uuid, m.roughnessMap?.uuid, m.metalnessMap?.uuid, m.emissive?.getHex(), m.emissiveIntensity, m.emissiveMap?.uuid,
          m.roughness, m.metalness, m.side, m.envMap?.uuid, m.envMapIntensity, m.polygonOffset, m.polygonOffsetUnits, m.polygonOffsetFactor, m.alphaTest, m.wireframe, m.flatShading].join('|');
        const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv, n = pos.count, mw = o.matrixWorld;
        nm.getNormalMatrix(mw);
        const P = new Float32Array(n * 3), N = new Float32Array(n * 3), U = new Float32Array(n * 2);
        for (let i = 0; i < n; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(mw); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z;
          v.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize(); N[i * 3] = v.x; N[i * 3 + 1] = v.y; N[i * 3 + 2] = v.z;
          if (uv) { U[i * 2] = uv.getX(i); U[i * 2 + 1] = uv.getY(i); }
        }
        const cnt = g.index ? g.index.count : n, I = new Uint32Array(cnt);
        for (let i = 0; i < cnt; i++) I[i] = g.index ? g.index.getX(i) : i;
        if (mw.determinant() < 0) for (let i = 0; i + 2 < cnt; i += 3) { const t = I[i + 1]; I[i + 1] = I[i + 2]; I[i + 2] = t; } // a mirrored part turns its triangles inside out
        let grp = groups.get(key);
        if (!grp) groups.set(key, (grp = { material: m, parts: [], verts: 0, idx: 0 }));
        grp.parts.push({ P, N, U, I, n, at: grp.verts });
        grp.verts += n; grp.idx += cnt;
        used.push(o);
      });
    }
    const root = new THREE.Group();
    for (const grp of groups.values()) {
      const P = new Float32Array(grp.verts * 3), N = new Float32Array(grp.verts * 3), U = new Float32Array(grp.verts * 2), I = new Uint32Array(grp.idx);
      let ii = 0;
      for (const p of grp.parts) {
        P.set(p.P, p.at * 3); N.set(p.N, p.at * 3); U.set(p.U, p.at * 2);
        for (let k = 0; k < p.I.length; k++) I[ii++] = p.I[k] + p.at;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(U, 2));
      geo.setIndex(new THREE.BufferAttribute(I, 1));
      const mesh = new THREE.Mesh(geo, grp.material);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      root.add(mesh);
    }
    for (const o of used) o.layers.set(1);
    this.merged = { root, used };
    this.scene.add(root);
   
  }

  dropMerge() {
    if (!this.merged) return;
    for (const o of this.merged.used) o.layers.set(0);
    this.scene.remove(this.merged.root);
    this.merged.root.traverse((o) => o.isMesh && o.geometry.dispose());
    this.merged = null;
   
  }

  invalidateMerge(ms = 2000) {
    this.dropMerge();
    clearTimeout(this.mergeTimer);
    this.mergeTimer = setTimeout(() => this.mergeStatic(), ms);
  }


  start() {
    const loop = () => {
      requestAnimationFrame(loop);
      if (this.plugin('plan')?.isOpen) return; // the 2D plan covers the whole window: do not draw the (heavy) 3D scene behind it
      this.renderFrame();
    };
    loop();
  }

  renderFrame() {
    for (const fn of this.frameHooks) fn();
    this.renderer.render(this.scene, this.camera);
  }
}
