import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Plugin } from '../core/Plugin.js';

// Rotate / zoom / pan around the house, plus a few fixed viewpoints.
export class OrbitView extends Plugin {
  static id = 'orbit';

  install() {
    const app = this.app;
    this.controls = new OrbitControls(app.camera, app.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.screenSpacePanning = true;
    // the same controls as the Sketchfab viewer: left button / one finger + drag: orbit around the point being looked at;
    // right or middle button (or Shift / Ctrl + left) / two fingers + drag: move; the wheel or pinch: zoom; the movement glides on after release;
    // double click: come closer to the clicked point (on the sky: back to the overview)
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    const el = app.renderer.domElement;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('dblclick', (e) => {
      const select = app.plugin('select3d');
      if (!this.controls.enabled || !select || select.measuring) return;
      const hit = select.pick(e);
      if (hit) this.focus(hit.point); else this.view('overview');
    });
    el.addEventListener('pointerdown', () => { this.flight = null; this.zoomLeft = 0; }); // the user takes over
    // the wheel zooms softly: the notches are collected here and applied over the next frames (see onFrame).
    // Capture phase, so the built-in stepped zoom of the orbit controls does not run as well
    this.zoomLeft = 0; // natural logarithm of the distance factor still to apply
    el.addEventListener('wheel', (e) => {
      if (!this.controls.enabled) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.flight = null;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1; // lines / pages -> pixels
      this.zoomLeft += e.deltaY * unit * (e.ctrlKey ? 10 : 1) * 0.00035; // ctrlKey: a pinch on a touch pad
    }, { capture: true, passive: false });

    // vertical slider, as in walking mode: the camera height (cm); moving it lifts or lowers the camera and its target together.
    // The scale is squared so that the low heights (a person's eye level) get the finer steps; it is hidden in walking mode and in the 2D plan.
    const box = (this.heightBox = document.createElement('div'));
    box.className = 'walk-height';
    if (matchMedia('(max-width: 700px)').matches) box.classList.add('collapsed'); // on a phone the slider starts folded
    box.hidden = true;
    box.innerHTML = '<span>גובה מצלמה</span><span class="mx">3000</span><input type="range" min="0" max="1000" step="1" orient="vertical"><span>0</span><b></b>';
    box.firstElementChild.addEventListener('click', () => box.classList.toggle('collapsed')); // the title folds the box
    const slider = box.querySelector('input'), label = box.querySelector('b');
    const MAXH = 3000, hOf = (v) => Math.max(10, MAXH * (v / 1000) ** 2), vOf = (h) => 1000 * Math.sqrt(Math.min(h, MAXH) / MAXH);
    let sliding = false;
    slider.addEventListener('pointerdown', () => { sliding = true; });
    addEventListener('pointerup', () => { sliding = false; });
    slider.addEventListener('input', () => {
      const dy = hOf(+slider.value) - app.camera.position.y;
      app.camera.position.y += dy; this.controls.target.y += dy;
    });
    slider.addEventListener('change', () => slider.blur());
    document.body.appendChild(box);
    app.onFrame(() => {
      const on = this.controls.enabled && !app.plugin('plan')?.isOpen;
      box.hidden = !on;
      if (on && !sliding) { slider.value = vOf(app.camera.position.y); label.textContent = Math.round(app.camera.position.y) + ' ס"מ'; }
    });
    let last = performance.now();
    app.onFrame(() => {
      const now = performance.now(), dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      if (!this.controls.enabled) return;
      this.fly(now);
      this.softZoom(dt);
      // the glide lasts the same time on a fast and on a slow computer
      this.controls.dampingFactor = 1 - Math.pow(0.85, dt * 60);
      this.controls.update();
    });
    app.on('loaded', () => { if (!this.started) { this.started = true; this.view('overview'); } });
  }

  // apply a part of the zoom that the wheel asked for
  softZoom(dt) {
    if (!this.zoomLeft) return;
    let step = this.zoomLeft * (1 - Math.pow(0.8, dt * 60));
    if (Math.abs(this.zoomLeft - step) < 0.001) step = this.zoomLeft;
    this.zoomLeft -= step;
    const cam = this.app.camera, t = this.controls.target;
    const dir = cam.position.clone().sub(t), dist = dir.length();
    dir.normalize();
    // a share of the distance, but close up it is taken of at least 150 cm, so the wheel never stops moving;
    // nearer than 50 cm the looked-at point is pushed ahead instead (not down through the ground)
    let next = dist + Math.max(dist, 150) * (Math.exp(step) - 1);
    if (next < 50) {
      const push = 50 - next;
      if (t.y + dir.y * (50 - push) > 20) t.addScaledVector(dir, -push);
      next = 50;
    }
    cam.position.copy(t).addScaledVector(dir, next);
  }

  // glide to half the distance, looking at the given point
  focus(point) {
    const cam = this.app.camera, t = this.controls.target;
    const to = point.clone().add(cam.position.clone().sub(t).multiplyScalar(0.5));
    this.flight = { start: performance.now(), pos: cam.position.clone(), target: t.clone(), toPos: to, toTarget: point.clone() };
  }

  fly(now) {
    const f = this.flight;
    if (!f) return;
    const k = Math.min(1, (now - f.start) / 400), ease = 1 - Math.pow(1 - k, 3);
    this.app.camera.position.lerpVectors(f.pos, f.toPos, ease);
    this.controls.target.lerpVectors(f.target, f.toTarget, ease);
    if (k === 1) this.flight = null;
  }

  // viewpoints relative to the middle of the house (cm)
  views() {
    const c = this.app.houseCenter(), k = this.app.houseHalfSpan() / 1400; // the whole-house views back off when there is more than one lot
    let x = c.x, z = c.z, y = 2600 * k;
    // a tall narrow screen (a phone held upright): back off until the whole width of the world fits
    const cam = this.app.camera;
    if (cam.aspect < 1 && this.app.house) { // the panel also asks for the labels before the house is loaded
      y = Math.max(y, (this.app.houseHalfSpan() / cam.aspect) * 1.05 / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)));
    }
    return {
      overview: { label: 'מבט כללי (תלת מימד)', pos: [x, y, z + 1], target: [x, 0, z] }, // straight down, north up: the same picture the plan starts with
    };
  }

  // a low look into a small room through its entry wall. Only that wall (the box `hide`: x, height and plan y ranges)
  // is taken away, everything else in the house stays. dir 1: from the south looking north, -1: from the north looking south
  peek({ x, z, dir, hide: [[x0, x1], [h0, h1], [z0, z1]] }) {
    this.app.plugin('walk')?.exit();
    this.uncut();
    this.flight = null;
    this.zoomLeft = 0;
    const P = (nx, ny, nz, c) => new THREE.Plane(new THREE.Vector3(nx, ny, nz), c);
    this.clip([P(-1, 0, 0, x0), P(1, 0, 0, -x1), P(0, -1, 0, h0), P(0, 1, 0, -h1), P(0, 0, -1, z0), P(0, 0, 1, -z1)]);
    this.app.camera.position.set(x, 110, z + dir * 310);
    this.controls.target.set(x, 118, z);
    this.controls.update();
  }

  // a look into a small room with some of what stands around it turned see-through, instead of taken away.
  // swap: names (or ids) of the items to take out; solid / see: boxes [x0, x1, h0, h1, y0, y1] drawn instead of them, opaque or
  // see-through; fade: names of items (the door) that stay, see-through
  ghostPeek({ pos, target, swap, solid, see, fade }) {
    this.app.plugin('walk')?.exit();
    this.uncut();
    this.flight = null;
    this.zoomLeft = 0;
    this.app.invalidateMerge(); // the originals are on show again before they are changed
    const restore = [], group = new THREE.Group();
    const items = (names) => [...this.app.items.values()].filter((it) => (names.includes(it.data.name) || names.includes(it.data.id)) && !it.data.planOnly);
    for (const it of items(swap)) { const was = it.object.visible; it.object.visible = false; restore.push(() => { it.object.visible = was; }); }
    for (const it of items(fade)) it.object.traverse((o) => {
      if (!o.isMesh) return;
      const was = o.material, thin = [].concat(was).map((m) => Object.assign(m.clone(), { transparent: true, opacity: 0.12, depthWrite: false }));
      o.material = Array.isArray(was) ? thin : thin[0];
      restore.push(() => { o.material = was; thin.forEach((m) => m.dispose()); });
    });
    const wall = new THREE.MeshStandardMaterial({ color: 0xf1eee8, roughness: 1 });
    const glass = new THREE.MeshStandardMaterial({ color: 0xf1eee8, roughness: 1, transparent: true, opacity: 0.08, depthWrite: false });
    const line = new THREE.LineBasicMaterial({ color: 0x55554f });
    for (const [boxes, mat] of [[solid, wall], [see, glass]]) for (const [x0, x1, h0, h1, y0, y1] of boxes) {
      const g = new THREE.BoxGeometry(x1 - x0, h1 - h0, y1 - y0), mesh = new THREE.Mesh(g, mat);
      mesh.position.set((x0 + x1) / 2, (h0 + h1) / 2, (y0 + y1) / 2);
      if (mat === glass) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(g), line));
      group.add(mesh);
    }
    this.app.scene.add(group);
    restore.push(() => { this.app.scene.remove(group); group.traverse((o) => o.geometry?.dispose()); });
    this.restore = restore;
    this.app.camera.position.set(...pos);
    this.controls.target.set(...target);
    this.controls.update();
    this.app.invalidateMerge();
  }

  // cut away what is inside all of the planes (a box); the grass is never cut
  clip(planes) {
    this.app.renderer.localClippingEnabled = true;
    this.app.scene.traverse((o) => {
      if (!o.material || o === this.app.ground) return;
      for (const m of [].concat(o.material)) { m.clippingPlanes = planes; m.clipIntersection = true; m.needsUpdate = true; }
    });
  }

  // back to a whole view: nothing is cut any more
  uncut() {
    this.clip(null);
    if (this.restore) {
      this.app.dropMerge();
      this.restore.forEach((undo) => undo());
      this.restore = null;
      this.app.invalidateMerge();
    }
    this.app.emit('uncut');
  }

  view(name) {
    this.uncut();
    this.flight = null;
    this.zoomLeft = 0;
    const v = this.views()[name];
    if (!v) return;
    // a viewpoint with .walk opens in walking mode (eye-height slider) at that spot
    if (v.walk && this.app.plugin('walk')) { this.app.plugin('walk').enter(v.walk); return; }
    this.app.plugin('walk')?.exit();
    this.app.camera.position.set(...v.pos);
    this.controls.target.set(...v.target);
    this.controls.update();
  }
}
