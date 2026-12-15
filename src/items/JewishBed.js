import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Item } from '../core/Item.js';
import { registry } from '../core/registry.js';
import { assetURL } from '../core/assets.js';

// A "Jewish bed": two single beds that can be pushed together into one double bed or pulled apart (click it in 3D to toggle).
// Both halves are built from the same glTF bed (data.model). Each is made narrower WITHOUT distorting it: only the middle of the frame, mattress and bedding
// is compressed (the side rails, legs and the bedding that hangs over the edges keep their size) and the pillows keep their size and are only moved.
// data.mattress = width of each mattress (cm), data.gap = how far the right half slides away (cm), data.x/y = the point between the halves when joined.
// The left half stays where it is, the right half slides east (in the bed's own frame), so the bed can stand against a wall.
// The open / closed state is only in the page (not saved in the data).
const cache = new Map();
const RIGID = { frame: 12, sheet: 10, duvet: 10, mattress: 0 }; // cm at each side that are not compressed

async function load(path) {
  if (!cache.has(path)) {
    cache.set(path, (async () => {
      const gltf = await new GLTFLoader().loadAsync(assetURL(path));
      gltf.scene.updateMatrixWorld(true);
      const parts = [];
      gltf.scene.traverse((o) => {
        if (!o.isMesh) return;
        const n = (o.name + ' ' + (o.parent?.name || '')).toLowerCase();
        const kind = /pillow/.test(n) ? 'pillow' : /matress|mattress/.test(n) ? 'mattress' : /frame/.test(n) ? 'frame' : /sheet/.test(n) ? 'sheet' : /duvet/.test(n) ? 'duvet' : 'frame';
        const geo = o.geometry.clone().applyMatrix4(o.matrixWorld);
        parts.push({ geo, mat: o.material, kind });
      });
      // centre on the frame (x, z) and stand it on the floor
      const box = new THREE.Box3();
      for (const p of parts) { p.geo.computeBoundingBox(); box.union(p.geo.boundingBox); }
      const frame = parts.filter((p) => p.kind === 'frame'), fb = new THREE.Box3();
      for (const p of frame) fb.union(p.geo.boundingBox);
      const cx = (fb.min.x + fb.max.x) / 2, cz = (fb.min.z + fb.max.z) / 2;
      for (const p of parts) { p.geo.translate(-cx, -box.min.y, -cz); p.geo.computeBoundingBox(); }
      const mat = parts.find((p) => p.kind === 'mattress');
      return { parts, matW: mat.geo.boundingBox.max.x - mat.geo.boundingBox.min.x, box };
    })());
  }
  return cache.get(path);
}



const ease = (t) => t * t * (3 - 2 * t);

export class JewishBed extends Item {
  static type = 'jewish-bed';
  static label = 'מיטה יהודית';
  static defaults = { x: 0, y: 0, elevation: 0, angle: 0, width: 194, depth: 218, height: 95, mattress: 80, gap: 50 };
  static editable = [
    ['x', 'מיקום X (מזרח)', -1000, 4000, 0.5],
    ['y', 'מיקום Y (דרום)', -1000, 4000, 0.5],
    ['angleDeg', 'סיבוב (מעלות)', -180, 360, 1],
  ];
  get angleDeg() { return +((this.data.angle || 0) * 180 / Math.PI).toFixed(2); }
  set angleDeg(v) { this.data.angle = (v * Math.PI) / 180; }

  splitBed = true;
  t = 0;
  target = 0;
  duration = 0.8; // seconds

  // width of one half (frame included); before the model is loaded the width in the data is used
  get half() { return this.W || this.data.width / 2; }

  // the two beds in the bed's own frame: centre x and width of each (the right one slides by data.gap)
  halves() {
    const W = this.half, s = (this.data.gap ?? 50) * ease(this.t);
    return [{ cx: -W / 2, w: W }, { cx: W / 2 + s, w: W }];
  }

  // rebuild() turns shadows on for every mesh; the fitted sheet should not receive the pillows' hard shadow (it showed as a black wedge)
  async rebuild() {
    await super.rebuild();
    for (const m of this.noShadow || []) m.receiveShadow = false;
  }

  async build() {
    const d = this.data, { parts, matW } = await load(d.model);
    const by = matW - d.mattress;                  // how much narrower each half is than the original bed
    const mapFor = (hw, k) => {                    // compress only the middle: |x| < m is scaled, the edges are just shifted in
      const m = Math.max(hw - k, by / 2 + 1), s = (2 * m - by) / (2 * m);
      return (x) => (Math.abs(x) < m ? x * s : x - Math.sign(x) * by / 2);
    };
    const squeeze = (ps) => {
      const matPart = ps.find((p) => p.kind === 'mattress');
      const matMap = mapFor(Math.max(Math.abs(matPart.geo.boundingBox.min.x), matPart.geo.boundingBox.max.x), 0);
      const mb = matPart.geo.boundingBox, L = d.length ? d.length / (mb.max.z - mb.min.z) : 1;   // data.length: the mattress length to stretch the bed to (cm)
      return ps.map((p) => {
        const g = p.geo.clone(), bb = g.boundingBox;
        if (p.kind === 'pillow') {                   // keep its size: only move it to where its centre ends up
          g.translate(matMap((bb.min.x + bb.max.x) / 2) - (bb.min.x + bb.max.x) / 2, 0, ((bb.min.z + bb.max.z) / 2) * (L - 1));
        } else {
          const map = mapFor(Math.max(Math.abs(bb.min.x), bb.max.x), RIGID[p.kind] ?? 10), pos = g.attributes.position;
          for (let i = 0; i < pos.count; i++) { pos.setX(i, map(pos.getX(i))); pos.setZ(i, pos.getZ(i) * L); }
          pos.needsUpdate = true;
          g.computeVertexNormals();
        }
        g.computeBoundingBox();
        return g;
      });
    };
    const geos = squeeze(parts);
    // data.leftModel: the left bed is this whole file (made straighter, in another program), narrowed like the right one; otherwise it is a copy of the right bed
    const left = d.leftModel ? await load(d.leftModel) : null, leftGeos = left ? squeeze(left.parts) : geos;
    const fb = new THREE.Box3();
    geos.forEach((g, i) => { if (parts[i].kind === 'frame') fb.union(g.boundingBox); });
    this.W = fb.max.x - fb.min.x;
    this.left = new THREE.Group(); this.right = new THREE.Group();
    for (const side of [this.left, this.right]) {
      const ps = side === this.left && left ? left.parts : parts;
      ps.forEach((p, i) => {
        const m = new THREE.Mesh((side === this.left ? leftGeos : geos)[i], p.mat);
        m.userData.shared = true;
        side.add(m);
      });
      this.object.add(side);
    }
    this.apply();
    if (!this.hooked) {
      this.hooked = true;
      let last = performance.now();
      const off = this.app.onFrame(() => {
        if (this.app.items.get(this.id) !== this) { off(); return; }
        const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        if (this.t === this.target) return;
        const st = dt / this.duration;
        this.t = this.target > this.t ? Math.min(this.target, this.t + st) : Math.max(this.target, this.t - st);
        this.apply();
      });
    }
  }

  apply() {
    if (!this.left) return;
    const [a, b] = this.halves();
    this.left.position.x = a.cx; this.right.position.x = b.cx;
  }

  toggle() { this.target = this.target ? 0 : 1; }

  footprint() {
    const { x = 0, y = 0, depth = 0, angle = 0 } = this.data, [a, b] = this.halves(), c = Math.cos(angle), s = Math.sin(angle);
    return [[a.cx - a.w / 2, -1], [b.cx + b.w / 2, -1], [b.cx + b.w / 2, 1], [a.cx - a.w / 2, 1]].map(([u, v]) => {
      const py = (v * depth) / 2;
      return [x + u * c - py * s, y + u * s + py * c];
    });
  }

  dimensions() { return { 'רוחב (מחוברות)': +(this.half * 2).toFixed(1), עומק: this.data.depth, גובה: this.data.height, 'רוחב מזרן': this.data.mattress }; }
}
registry.add(JewishBed);
