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
    this.noShadow = [];
    const d = this.data, { parts, matW } = await load(d.model);
    const by = matW - d.mattress;                  // how much narrower each half is than the original bed
    const mapFor = (hw, k) => {                    // compress only the middle: |x| < m is scaled, the edges are just shifted in
      const m = Math.max(hw - k, by / 2 + 1), s = (2 * m - by) / (2 * m);
      return (x) => (Math.abs(x) < m ? x * s : x - Math.sign(x) * by / 2);
    };
    const matPart = parts.find((p) => p.kind === 'mattress');
    const matMap = mapFor(Math.max(Math.abs(matPart.geo.boundingBox.min.x), matPart.geo.boundingBox.max.x), 0);
    const geos = parts.map((p) => {
      const g = p.geo.clone(), bb = g.boundingBox;
      if (p.kind === 'pillow') {                   // keep its size: only move it to where its centre ends up
        g.translate(matMap((bb.min.x + bb.max.x) / 2) - (bb.min.x + bb.max.x) / 2, 0, 0);
      } else {
        const map = mapFor(Math.max(Math.abs(bb.min.x), bb.max.x), RIGID[p.kind] ?? 10), pos = g.attributes.position;
        for (let i = 0; i < pos.count; i++) pos.setX(i, map(pos.getX(i)));
        pos.needsUpdate = true;
        g.computeVertexNormals();
      }
      g.computeBoundingBox();
      return g;
    });
    const fb = new THREE.Box3();
    geos.forEach((g, i) => { if (parts[i].kind === 'frame') fb.union(g.boundingBox); });
    this.W = fb.max.x - fb.min.x;
    this.left = new THREE.Group(); this.right = new THREE.Group();
    for (const side of [this.left, this.right]) {
      parts.forEach((p, i) => {
        if (side === this.left && (p.kind === 'sheet' || p.kind === 'duvet')) return; // the left bed is made: its bedding is rebuilt below
        if (side === this.left && p.kind === 'pillow') return;                         // the made bed has its own pair of pillows, below
        let mat = p.mat;
        if (side === this.left && p.kind === 'frame' && mat.aoMap) { mat = mat.clone(); mat.aoMap = null; } // baked shadow belongs to the original pillows' spot
        const m = new THREE.Mesh(geos[i], mat);
        m.userData.shared = true;
        side.add(m);
      });
      this.object.add(side);
    }
    this.makeBedding(parts);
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

  // The left bed, made: a duvet laid straight over the mattress and rolled over its sides and foot, with the sheet turned back at the pillows.
  // Same fabric as the original duvet and sheet (the stripes are taken from the part of the texture the original duvet uses).
  makeBedding(parts) {
    const mb = parts.find((p) => p.kind === 'mattress').geo.boundingBox, pil = parts.filter((p) => p.kind === 'pillow').map((p) => p.geo.boundingBox);
    const hs = Math.sign(pil.reduce((s, b) => s + (b.min.z + b.max.z) / 2, 0)) || -1;                     // the pillows lie at the head: +z or -z
    const foot = hs > 0 ? mb.min.z - 4 : mb.max.z + 4;                                                      // foot end of the duvet, a little past the mattress
    const edge = hs > 0 ? Math.min(...pil.map((b) => b.min.z)) : Math.max(...pil.map((b) => b.max.z));       // the pillows' edge nearest the foot
    const top = mb.max.y, hw = this.data.mattress / 2 + 1;
    // texture area used by the original duvet
    const uv = { u0: 1, u1: 0, v0: 1, v1: 0 }, duvetParts = parts.filter((p) => p.kind === 'duvet');
    for (const p of duvetParts) { const a = p.geo.attributes.uv; for (let i = 0; i < a.count; i++) { uv.u0 = Math.min(uv.u0, a.getX(i)); uv.u1 = Math.max(uv.u1, a.getX(i)); uv.v0 = Math.min(uv.v0, a.getY(i)); uv.v1 = Math.max(uv.v1, a.getY(i)); } }
    // two pillows side by side (as in a made single bed): the original pillow, scaled evenly (no distortion) to fit two across the mattress
    const pp = parts.find((q) => q.kind === 'pillow' && q.mat.name === 'Pillow_1') || parts.find((q) => q.kind === 'pillow');
    pp.geo.computeBoundingBox();
    const pb = pp.geo.boundingBox, k = Math.min(1, (this.data.mattress - 2) / 2 / (pb.max.x - pb.min.x));
    for (const sx of [-1, 1]) {
      const g = pp.geo.clone();
      g.translate(-(pb.min.x + pb.max.x) / 2, -pb.min.y, -(pb.min.z + pb.max.z) / 2); g.scale(k, k, k);
      g.translate(sx * (this.data.mattress / 4), top + 1.9, (pb.min.z + pb.max.z) / 2 + hs * 2);
      const m = new THREE.Mesh(g, pp.mat); m.userData.shared = false; this.left.add(m);
    }
    const clean = (m0) => { const m = m0.clone(); m.aoMap = null; m.lightMap = null; m.emissiveMap = null; return m; };
    const duvetMat = clean(duvetParts[0].mat), sheetMat = clean(parts.find((p) => p.kind === 'sheet').mat);
    // a profile across one direction: flat in the middle with a gentle puff, rolling down at both ends (drop D, run R)
    const profile = (a0, a1, D0, D1, R, puff, n) => {
      const out = [], q = 5;
      for (let k = 0; k <= q; k++) { const t = (k / q) * (Math.PI / 2); out.push([a0 - R * Math.sin(t), -D0 * (1 - Math.cos(t))]); }     // from the low outer end up to the edge
      out.reverse();
      for (let k = 1; k < n; k++) { const t = k / n; out.push([a0 + (a1 - a0) * t, puff * Math.sin(Math.PI * t)]); }
      for (let k = 0; k <= q; k++) { const t = (k / q) * (Math.PI / 2); out.push([a1 + R * Math.sin(t), -D1 * (1 - Math.cos(t))]); }
      return out;
    };
    const sheet = (xs, zs, y0, mat, extra) => {
      const nx = xs.length, nz = zs.length, P = [], U = [], I = [];
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
        P.push(xs[i][0], y0 + xs[i][1] + zs[j][1] + (extra ? extra(xs[i][0], zs[j][0]) : 0), zs[j][0]);
        U.push(uv.u0 + (uv.u1 - uv.u0) * (i / (nx - 1)), uv.v0 + (uv.v1 - uv.v0) * (j / (nz - 1)));
      }
      for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1; I.push(a, c, b, b, c, d); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
      g.setIndex(I); g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat); m.userData.shared = false; (this.noShadow ||= []).push(m); this.left.add(m);
    };
    // like a made bed in a catalogue photo: the mattress in its blue fitted sheet, the striped duvet laid straight over it from the foot up to a little below the pillows,
    // its top edge folded back in a soft cuff, so a strip of the blue sheet shows between the pillows and the duvet
    const hwm = this.data.mattress / 2 + 0.6, hwd = this.data.mattress / 2 + 2.5, gap = 9, cuff = 11;
    const zEnd = edge - hs * gap;                                                                           // the head end of the duvet
    const lo = Math.min(mb.min.z, mb.max.z), hi = Math.max(mb.min.z, mb.max.z);
    const zs = (a, b, Da, Db, R, n) => profile(a, b, Da, Db, R, 0, n).sort((p, q) => p[0] - q[0]);
    sheet(profile(-hwm, hwm, 9, 9, 4, 0.3, 10), hs > 0 ? zs(lo, hi + 6, 7, 1, 4, 16) : zs(lo - 6, hi, 1, 7, 4, 16), top + 1.8, sheetMat);              // the fitted sheet over the whole mattress
    const soft = (x, z) => 0.5 * Math.sin(0.13 * x + 0.7) * Math.cos(0.045 * z) + 0.35 * Math.sin(0.31 * x + 2 * Math.cos(0.02 * z));    // faint soft waves
    const ridge = (z) => 2.6 * Math.exp(-(((z - (zEnd - hs * cuff * 0.5)) / (cuff * 0.45)) ** 2));         // the folded-back cuff along the top edge
    const lenFoot = hs > 0 ? mb.min.z - 4 : mb.max.z + 4;
    const zsDuvet = hs > 0 ? zs(lenFoot, zEnd, 16, 1.5, 7, 22) : zs(zEnd, lenFoot, 1.5, 16, 7, 22);
    sheet(profile(-hwd, hwd, 16, 16, 7, 1.4, 14), zsDuvet, top + 4.4, duvetMat, (x, z) => soft(x, z) + ridge(z));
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
