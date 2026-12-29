import { Plugin } from '../core/Plugin.js';
import { moveWall } from '../structure/editing.js';
import { drawSymbol } from './planSymbols.js';
import { assetURL } from '../core/assets.js';

// Floor plan drawn from the same data: rooms with areas, walls, doors/windows, furniture outlines,
// dimension lines. Edit by dragging (furniture, walls, room corners), measure between any two points,
// and print to PDF.
// walls are dark; the 'wall thickness' checkbox colours them by thickness (cm), with a legend in the corner
const WALL_COLORS = { 5: '#f2b705', 6: '#868e96', 8: '#15aabf', 10: '#1c7ed6', 12: '#e64980', 14: '#8d5524', 15: '#f76707', 20: '#2f9e44', 30: '#e03131', 40: '#7048e8' };
const WALL_NAMES = { 15: 'כיסוי מיכל', 20: 'קיר רגיל', 30: 'ממ"ד', 40: 'עמוד' };
// wall pieces that are items: an east or west wall is as thick as its width, any other as its depth (a long 'thickness' means the piece lies the other way)
const itemWall = (d) => {
  if (d.wall) return d.wall; // a wall drawn as one outline says its thickness
  if (!/קיר/.test(d.name || '')) return 0;
  const t = /קיר (מערבי|מזרחי)/.test(d.name) ? d.width : d.depth;
  return Math.round(t > 20 ? Math.min(d.width, d.depth) : t);
};

export class PlanView2D extends Plugin {
  static id = 'plan';

  install() {
    const app = this.app;
    const wrap = (this.wrap = document.createElement('div'));
    wrap.className = 'plan-view';
    wrap.hidden = true;
    wrap.innerHTML = `<div class="plan-bar">
      <button data-mode="edit" class="on">בחירה והזזה</button><button data-mode="measure">מדידה</button>
      <label><input type="checkbox" data-thick> עובי קירות</label>
      <button data-act="fit">התאם למסך</button><button data-act="print">הדפסה / PDF</button><button data-act="close">חזרה לתלת-ממד</button>
      <span class="plan-hint"></span></div><canvas></canvas>`;
    document.body.appendChild(wrap);
    this.canvas = wrap.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.hint = wrap.querySelector('.plan-hint');
    this.mode = 'edit';
    this.measure = null;
    wrap.querySelector('.plan-bar').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.mode) { this.setMode(b.dataset.mode); }
      if (b.dataset.act === 'fit') this.fit();
      if (b.dataset.act === 'print') this.print();
      if (b.dataset.act === 'close') this.close();
    });
    wrap.querySelector('[data-thick]').addEventListener('change', (e) => { this.showThickness = e.target.checked; this.draw(); });
    this.bindPointer();
    addEventListener('resize', () => this.isOpen && this.draw());
    addEventListener('keydown', (e) => this.onKey(e));
    app.on('change', () => this.isOpen && this.draw());
    app.on('select', () => this.isOpen && this.draw());
    const f = app.panel?.folder('תצוגה');
    if (f) {
      // first in the view list (the default view stays the 3D overview, which is second)
      const c = f.add({ 'תוכנית קומה (שרטוט דו מימד)': () => this.open() }, 'תוכנית קומה (שרטוט דו מימד)');
      f.$children.prepend(c.domElement);
      // choosing any other view leaves the plan, otherwise the change happens hidden behind it
      f.$children.addEventListener('click', (e) => { if (this.isOpen && !c.domElement.contains(e.target) && e.target.closest('.controller')) this.close(); });
    }
  }

  get isOpen() { return !this.wrap.hidden; }
  open() { this.wrap.hidden = false; this.fit(); this.setMode(this.mode); }
  close() { this.wrap.hidden = true; }
  setMode(m) {
    this.mode = m;
    this.wrap.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    this.hint.textContent = m === 'measure'
      ? 'גרור בין שתי נקודות כדי למדוד (נצמד לפינות). '
      : matchMedia('(pointer: coarse)').matches
        ? 'הקשה לבחירה, גרירת פריט נבחר להזזתו. אצבע אחת: הזזת התצוגה, שתי אצבעות: זום.'
        : 'לחץ לבחירה, גרור להזזה. חצים: הזזה בס"מ (Shift = 10). Delete: מחיקת רהיט. גלגלת: זום, גרירה ימנית: הזזת התצוגה.';
    this.draw();
  }

  // ---------- view transform ----------
  fit() {
    // a lot that exists only in the 2D sketch (rect with lot: true) is part of the view too
    const pts = [...this.app.lots.flatMap((l) => l.points), ...(this.app.house.sketch || []).filter((k) => k.lot).flatMap((k) => [[k.rect[0], k.rect[1]], [k.rect[2], k.rect[3]]])];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight - 44;
    const bw = Math.max(...xs) - Math.min(...xs), bh = Math.max(...ys) - Math.min(...ys);
    this.scale = Math.max(0.01, Math.min(w / (bw + 200), h / (bh + 200))); // never zero or negative, even if the window is tiny
    this.ox = w / 2 - ((Math.min(...xs) + Math.max(...xs)) / 2) * this.scale;
    this.oy = h / 2 - ((Math.min(...ys) + Math.max(...ys)) / 2) * this.scale;
    this.draw();
  }
  toScreen([x, y]) { return [x * this.scale + this.ox, y * this.scale + this.oy]; }
  toPlan(sx, sy) { return [(sx - this.ox) / this.scale, (sy - this.oy) / this.scale]; }

  // ---------- drawing ----------
  draw(ctx = this.ctx, forPrint = false) {
    if (!forPrint) {
      const c = this.canvas, dpr = devicePixelRatio || 1;
      c.width = c.clientWidth * dpr; c.height = c.clientHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const app = this.app, S = this.scale;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    const poly = (pts, fill, stroke, lw = 1) => {
      ctx.beginPath();
      pts.forEach((p, i) => { const [x, y] = this.toScreen(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
    };
    const text = (s, [x, y], size = 12, color = '#222', bold = false, dir = 'rtl', align = 'center') => {
      ctx.font = `${bold ? 'bold ' : ''}${size * (this.fontScale || 1)}px Arial`;
      ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.direction = dir;
      ctx.fillText(s, x, y);
    };

    const used = new Set(); // wall thicknesses drawn, for the legend
    const wallColor = (th) => { if (!this.showThickness) return '#3c3f42'; const n = Math.round(th); used.add(n); return WALL_COLORS[n] || '#000000'; };
    const itemColor = (d, pts) => { const th = itemWall(d); if (!th) return false; const col = wallColor(th); poly(pts, col, col, 1); return true; };

    for (const lot of app.lots) poly(lot.points, '#eef6e8', '#5c8f45', 1.5);
    for (const r of app.rooms) {
      poly(r.data.points, app.floorOverride || r.data.floorColor, null);
    }
    // not drawn on the plan: people (clearance test), ceiling lights, bins and toilet-paper holders
    const noPlan = (d) => d.planHide || d.type === 'person' || d.type === 'light' || d.name === 'פח אשפה' || d.name === 'נייר טואלט';
    for (const it of app.furniture) {
      if (it.data.opening || noPlan(it.data)) continue;
      if (itemColor(it.data, it.footprint())) continue;
      if (!it.data.planDash && !drawSymbol(ctx, it, (p) => this.toScreen(p), S)) poly(it.footprint(), 'rgba(120,120,120,0.08)', '#9a9a9a', 0.7);
    }
    // items whose models are still loading (data only): a plain outline, replaced by the real symbol once built
    let waiting = false;
    for (const d of app.pendingPlan || []) {
      if (d.opening || noPlan(d) || app.items.has(d.id)) continue;
      waiting = true;
      const { x = 0, y = 0, width = 0, depth = 0, angle = 0 } = d, c = Math.cos(angle), s = Math.sin(angle);
      const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [x + (u * width / 2) * c - (v * depth / 2) * s, y + (u * width / 2) * s + (v * depth / 2) * c]);
      if (!itemColor(d, pts)) poly(pts, 'rgba(120,120,120,0.08)', '#9a9a9a', 0.7);
    }
    if (waiting && !forPrint && !this.waitTimer) this.waitTimer = setTimeout(() => { this.waitTimer = null; if (this.isOpen) this.draw(); }, 700);
    // room names, areas and sizes are drawn after the furniture, so they stay on top of it
    for (const r of app.rooms) {
      if (!r.data.name) continue;
      const b = r.bounds(), c = this.toScreen([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]);
      const fs = Math.max(9, Math.min(15, S * 22));
      // "חדר 3.5×4.5 (א)" is shown as "חדר 1" (the letter becomes a number), then its size (east-west x north-south) and area
      const m = /^חדר\s*[\d.]+\s*[×xX]\s*[\d.]+\s*\(([א-י])\)/.exec(r.data.name);
      const title = m ? `חדר ${'אבגדהוזחטי'.indexOf(m[1]) + 1}` : r.data.name;
      const cm = (v) => Math.round(v), [d0, d1] = [r.roomWidth, r.roomDepth]; // east-west x north-south
      text(title, [c[0], c[1] - fs * 1.1], fs, '#1d2b36', true);
      text(`${cm(d0)}x${cm(d1)}`, c, fs * 0.85, '#33464f', false, 'ltr');
      text(`${(r.area() / 10000).toFixed(2)} מ"ר`, [c[0], c[1] + fs * 1.1], fs * 0.85, '#33464f');
    }
    for (const w of app.walls) { const col = wallColor(w.data.thickness); poly(w.footprint(), col, col, 1); } // the thin outline closes the hairline gaps where two walls meet
    for (const w of app.walls) this.drawOpenings(ctx, w);
    // sketch (data.house.sketch = [{rect:[x0,y0,x1,y1], label, color} | {line:[[x,y],[x,y]], label, color}]): a proposal drawn over the plan, not built
    for (const k of app.house.sketch || []) {
      const col = k.color || '#8d99a6';
      const fs = Math.max(7, Math.min(11, S * 15));
      if (k.image) {
        // a picture of a plan laid on the lot at its real size; multiply keeps its white paper from hiding the ground
        const im = (this.pictures ||= {})[k.image.src] ||= Object.assign(new Image(), { onload: () => this.draw(), src: assetURL(k.image.src) });
        if (im.complete && im.naturalWidth) {
          const [a0, b0] = this.toScreen([k.image.rect[0], k.image.rect[1]]), [a1, b1] = this.toScreen([k.image.rect[2], k.image.rect[3]]);
          ctx.save(); ctx.globalCompositeOperation = 'multiply'; // rect is the picture before turning; rotate (degrees, clockwise) turns it around its middle
    ctx.translate((a0 + a1) / 2, (b0 + b1) / 2); ctx.rotate((k.image.rotate || 0) * Math.PI / 180);
    ctx.drawImage(im, (a0 - a1) / 2, (b0 - b1) / 2, a1 - a0, b1 - b0); ctx.restore();
        }
      } else if (k.step) {
        // a stair tread, drawn like the built stairs: the base and the plate on it, one over the other
        const [x0, y0, x1, y1] = k.rect, pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
        for (let i = 0; i < 2; i++) poly(pts, 'rgba(120,120,120,0.08)', '#9a9a9a', 0.7);
      } else if (k.rect) {
        const [a0, b0] = this.toScreen([k.rect[0], k.rect[1]]), [a1, b1] = this.toScreen([k.rect[2], k.rect[3]]);
        ctx.save(); ctx.globalAlpha = 0.55; ctx.fillStyle = col; ctx.fillRect(a0, b0, a1 - a0, b1 - b0); ctx.globalAlpha = 1;
        ctx.strokeStyle = '#4b5560'; ctx.lineWidth = 1; if (!k.plain) ctx.strokeRect(a0, b0, a1 - a0, b1 - b0); ctx.restore();
        if (k.label && k.sub) {
          text(k.label, [(a0 + a1) / 2, (b0 + b1) / 2 - fs * 0.6], fs, '#1d2b36', false);
          text(k.sub, [(a0 + a1) / 2, (b0 + b1) / 2 + fs * 0.6], fs, k.subColor || '#e03131', true, 'ltr');
        } else if (k.label) {
          // a label may hold several lines ("\n"), one under the other: centred, or ending at the rect's right side (align: 'right')
          const ls = String(k.label).split('\n');
          ls.forEach((t, i) => text(t, [k.align === 'right' ? a1 : (a0 + a1) / 2, (b0 + b1) / 2 + (i - (ls.length - 1) / 2) * fs * 1.2], fs, '#1d2b36', false, 'rtl', k.align || 'center'));
        }
      } else if (k.swing && !/^mid/.test(k.tag || '')) {
        const [hx, hy] = this.toScreen(k.swing.hinge), r = k.swing.r * S;
        ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(hx + r * Math.cos(k.swing.from), hy + r * Math.sin(k.swing.from)); ctx.arc(hx, hy, r, k.swing.from, k.swing.to, !!k.swing.ccw); ctx.stroke();
        ctx.setLineDash(k.dash ? [4, 3] : []); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx + r * Math.cos(k.swing.to), hy + r * Math.sin(k.swing.to)); ctx.stroke(); ctx.restore();
      } else if (k.window) {
        // architect's window symbol: the wall is opened, with the frame's two faces and the glass line between them
        const [[a0, b0], [a1, b1]] = k.window.map((q) => this.toScreen(q)), len = Math.hypot(a1 - a0, b1 - b0), t = 20 * S;
        ctx.save(); ctx.translate(a0, b0); ctx.rotate(Math.atan2(b1 - b0, a1 - a0));
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, -t / 2, len, t); ctx.strokeStyle = '#1d2226'; ctx.lineWidth = 1; ctx.strokeRect(0, -t / 2, len, t);
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(len, 0); ctx.stroke(); ctx.restore();
      } else if (k.mirror) {
        this.drawMirror(ctx, k.mirror, noPlan, poly, itemColor);
      } else if (k.line && !k.over) {
        const [a0, b0] = this.toScreen(k.line[0]), [a1, b1] = this.toScreen(k.line[1]);
        const isWall = !k.dash && (k.thick >= 10 || (k.thick >= 5 && k.color === '#3c3f42'));
        ctx.save(); ctx.strokeStyle = isWall && this.showThickness ? wallColor(k.thick) : col; ctx.lineWidth = k.thick ? k.thick * S : 4; ctx.lineCap = k.thick ? 'butt' : 'round'; if (k.dash) ctx.setLineDash([7, 5]); ctx.beginPath(); ctx.moveTo(a0, b0); ctx.lineTo(a1, b1); ctx.stroke(); ctx.restore();
        if (k.label) text(k.label, [(a0 + a1) / 2 + (k.dx || 0), (b0 + b1) / 2 + (k.dy ?? 12)], fs, col, true);
      }
    }
    // doors of the sketched houses, after all their walls: drawn like the built doors (opening, leaf and quarter swing)
    for (const k of app.house.sketch || []) if (k.swing && /^mid/.test(k.tag || '')) this.drawSketchDoor(ctx, k);
    // marks (data.house.marks = [{label, from:[x,y], to:[x,y], color}]): a thick coloured line with a label, e.g. a planned entrance
    for (const m of app.house.marks || []) {
      const [x0, y0] = this.toScreen(m.from), [x1, y1] = this.toScreen(m.to);
      ctx.save(); ctx.strokeStyle = m.color || '#e02020'; ctx.lineWidth = 5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.restore();
      text(m.label, [(x0 + x1) / 2, m.labelAbove ? Math.min(y0, y1) - 14 : Math.max(y0, y1) + 14], Math.max(10, Math.min(13, S * 18)), m.color || '#e02020', true);
    }

    // options (data.house.options = [{name, points}]): rooms that are only a possibility, drawn dashed in the plan and not built
    for (const o of app.house.options || []) {
      ctx.save(); ctx.setLineDash([10, 7]);
      // o.lines: only these sides are dashed (the rest of the outline is already walls)
      if (o.lines) for (const l of o.lines) poly(l, null, '#b06a1a', 2);
      else poly(o.points, null, '#b06a1a', 2);
      ctx.restore();
      const xs = o.points.map((q) => q[0]), ys = o.points.map((q) => q[1]);
      const c = this.toScreen([(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]);
      const fs = Math.max(9, Math.min(14, S * 20));
      const names = String(o.name).split('\n');
      names.forEach((t, i) => text(t, [c[0], c[1] - fs * 1.1 * (names.length - i)], fs, '#8a4f12', true));
      text(`${(Math.max(...xs) - Math.min(...xs)).toFixed(0)}x${(Math.max(...ys) - Math.min(...ys)).toFixed(0)}`, c, fs * 0.85, '#8a4f12', false, 'ltr');
      text(`${((Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)) / 10000).toFixed(2)} מ"ר`, [c[0], c[1] + fs * 1.1], fs * 0.85, '#8a4f12');
    }

    // sketch lines with "over" recolour that part of the option outline: the same dashes, in the line's colour
    for (const k of app.house.sketch || []) {
      if (!k.over || !k.line) continue;
      const [a0, b0] = this.toScreen(k.line[0]), [a1, b1] = this.toScreen(k.line[1]);
      ctx.save(); ctx.beginPath(); // widened only across the line and pulled in at its ends, so the colour never spills onto the side around a corner
      const up = Math.abs(a1 - a0) < Math.abs(b1 - b0), pad = up ? [3, -2] : [-2, 3];
      ctx.rect(Math.min(a0, a1) - pad[0], Math.min(b0, b1) - pad[1], Math.abs(a1 - a0) + 2 * pad[0], Math.abs(b1 - b0) + 2 * pad[1]); ctx.clip();
      ctx.setLineDash([10, 7]);
      // a touch wider than the orange underneath, so none of it shows through at the edges and muddies the colour
      for (const o of app.house.options || []) poly(o.points, null, k.color, 3);
      ctx.restore();
    }

    // items with data.planColor are drawn as a filled footprint in the plan only (3D keeps the item's own color)
    for (const it of app.furniture) {
      const c = it.data.planColor;
      if (!c) continue;
      const [px, py] = this.toScreen([it.data.x, it.data.y]);
      const w = it.data.width * this.scale, h = it.data.depth * this.scale;
      ctx.save(); ctx.translate(px, py); ctx.rotate(it.data.angle || 0);
      if (it.data.planOutline) { ctx.strokeStyle = c; ctx.lineWidth = it.data.planDash ? 2 : 3; if (it.data.planDash) ctx.setLineDash([10, 7]); ctx.strokeRect(-w / 2, -h / 2, w, h); } else { ctx.fillStyle = c; ctx.fillRect(-w / 2, -h / 2, w, h); }
      ctx.restore();
    }
    // door swing drawn for doors that are not wall openings (data.swingMark = {hinge:[x,y], r, from, to} in plan cm / radians)
    for (const it of app.furniture) {
      const m = it.data.swingMark;
      if (!m) continue;
      const [hx, hy] = this.toScreen(m.hinge), r = m.r * this.scale;
      ctx.strokeStyle = '#7d8790'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx + r * Math.cos(m.from), hy + r * Math.sin(m.from));
      ctx.moveTo(hx, hy); ctx.lineTo(hx + r * Math.cos(m.to), hy + r * Math.sin(m.to));
      ctx.moveTo(hx + r * Math.cos(m.from), hy + r * Math.sin(m.from));
      ctx.arc(hx, hy, r, m.from, m.to); ctx.stroke();
    }
    for (const d of app.house.dimensions || []) this.drawDimension(ctx, d.start, d.end, d.offset, '#3b6ea8');

    const sel = app.selected;
    if (sel && !forPrint) {
      poly(sel.footprint(), 'rgba(255,122,0,0.12)', '#ff7a00', 2);
      if (sel.constructor.type === 'room') for (const p of sel.data.points) {
        const [x, y] = this.toScreen(p);
        ctx.fillStyle = '#ff7a00'; ctx.fillRect(x - 4, y - 4, 8, 8);
      }
      if (sel.constructor.type === 'wall') {
        const fp = sel.footprint();
        this.drawDimension(ctx, fp[0], fp[1], -25, '#ff7a00');
      } else if (sel.constructor.type !== 'room') {
        const fp = sel.footprint();
        this.drawDimension(ctx, fp[0], fp[1], -15, '#ff7a00');
        this.drawDimension(ctx, fp[1], fp[2], -15, '#ff7a00');
      }
    }
    if (this.measure && !forPrint) {
      const { a, b } = this.measure;
      this.drawDimension(ctx, a, b, 0, '#d0021b', true);
      const [sx, sy] = this.toScreen(b);
      text(`Δx ${Math.abs(b[0] - a[0]).toFixed(1)}  Δy ${Math.abs(b[1] - a[1]).toFixed(1)}`, [sx, sy + 18], 12, '#d0021b', false, 'ltr');
    }

    const list = [...used].sort((a, b) => a - b);
    if (!list.length) return;
    ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(8, 8, 160, 30 + list.length * 20);
    ctx.strokeStyle = '#9a9a9a'; ctx.lineWidth = 1; ctx.strokeRect(8, 8, 160, 30 + list.length * 20);
    text('עובי קיר (ס"מ)', [88, 22], 12, '#222', true);
    list.forEach((th, i) => {
      ctx.fillStyle = WALL_COLORS[th] || '#000000'; ctx.fillRect(128, 37 + i * 20, 30, 12);
      text(String(th), [112, 43 + i * 20], 12, '#222', false, 'ltr');
      if (WALL_NAMES[th]) text(WALL_NAMES[th], [96, 43 + i * 20], 12, '#222', false, 'rtl', 'right');
    });
  }

  // sketch {mirror:{from:[x0,y0,x1,y1], to:[x,y], skip:[groups or names]}}: the furniture that stood inside `from` (snapshot in items), drawn there (plan only, nothing is built)
  // turned a quarter anticlockwise (its west side faces south), with the turned rectangle's south-west corner at `to`
  drawMirror(ctx, { from: [x0, y0, x1, y1], to: [tx, ty], skip = [], turn, shift, items = [] }, noPlan, poly, itemColor) {
    const app = this.app, S = this.scale;
    // items: a frozen copy of the furniture (in house.json), so moving things in the source house does not move them here
    const all = items;
    for (const s of all) {
      // countertops are outlines (points), not a box around s.x, s.y
      if (s.points && !s.lazy && !skip.includes(s.group) && !skip.includes(s.name)) {
        const pts = s.points.map(([px, py]) => [px + (s.x || 0), py + (s.y || 0)]);
        if (pts.every(([px, py]) => px >= x0 && px <= x1 && py >= y0 && py <= y1)) poly(pts.map(([px, py]) => [tx + (py - y0), ty - (px - x0)]), 'rgba(120,120,120,0.08)', '#9a9a9a', 0.7);
        continue;
      }
      const inside = s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1;
      if (!inside || s.lazy || s.opening || noPlan(s) || skip.includes(s.group) || skip.includes(s.name)) continue;
      const d = { ...s, x: tx + (s.y - y0), y: ty - (s.x - x0), angle: (s.angle || 0) - Math.PI / 2 };
      // turn: {group, about:[x,y], to:[x,y]} turns that group a quarter clockwise around `about` and moves `about` to `to`
      if (turn && s.group === turn.group) Object.assign(d, { x: turn.to[0] - (d.y - turn.about[1]), y: turn.to[1] + (d.x - turn.about[0]), angle: d.angle + Math.PI / 2 });
      // shift: [{match, by:[dx,dy]}] moves the items whose name matches `match`
      for (const m of shift || []) if (new RegExp(m.match).test(s.name || '')) { d.x += m.by[0]; d.y += m.by[1]; }
      const c = Math.cos(d.angle), n = Math.sin(d.angle), w = d.width || 0, h = d.depth || 0;
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [d.x + (u * w / 2) * c - (v * h / 2) * n, d.y + (u * w / 2) * n + (v * h / 2) * c]);
      if (itemColor(d, corners)) continue;
      if (!drawSymbol(ctx, { data: d }, (q) => this.toScreen(q), S)) poly(corners, 'rgba(120,120,120,0.08)', '#9a9a9a', 0.7);
      if (d.planColor) poly(corners, d.planOutline ? null : d.planColor, d.planOutline ? d.planColor : null, 3);
    }
  }

  drawOpenings(ctx, w) {
    const [x0, y0] = w.data.start, [dx, dy] = w.dir(), h = w.data.thickness / 2;
    const p = (u, v) => this.toScreen([x0 + dx * u - dy * v, y0 + dy * u + dx * v]);
    for (const o of w.openings()) {
      const q = [p(o.from, -h), p(o.to, -h), p(o.to, h), p(o.from, h)];
      ctx.beginPath(); q.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.strokeStyle = '#3c3f42'; ctx.lineWidth = 1;
      if (!o.door) {
        // window or sliding glass: two thin lines along the wall
        for (const v of [-h / 3, h / 3]) { const [a, b] = [p(o.from, v), p(o.to, v)]; ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); }
      } else {
        if (o.hasSwingMark) continue;
        if (o.planSwing) {
          // door with its own hinge and swing side (same convention as DoorToggle): hinge = centre + hinge * (leaf / 2) along the door's x axis, the leaf opens towards swing * local +z
          const s = o.planSwing, ex = [Math.cos(s.angle), Math.sin(s.angle)], ez = [-Math.sin(s.angle), Math.cos(s.angle)];
          const hp = this.toScreen([s.x + s.hinge * (s.leaf / 2) * ex[0], s.y + s.hinge * (s.leaf / 2) * ex[1]]), r = s.leaf * this.scale;
          const a1 = Math.atan2(-s.hinge * ex[1], -s.hinge * ex[0]), a2 = Math.atan2(s.swing * ez[1], s.swing * ez[0]);
          let diff = a2 - a1; while (diff > Math.PI) diff -= 2 * Math.PI; while (diff <= -Math.PI) diff += 2 * Math.PI;
          ctx.beginPath(); ctx.moveTo(hp[0], hp[1]); ctx.arc(hp[0], hp[1], r, a1, a2, diff < 0); ctx.closePath();
          ctx.strokeStyle = '#7d8790'; ctx.stroke();
          continue;
        }
        // door: leaf and quarter swing
        const r = (o.to - o.from) * this.scale, [hx, hy] = p(o.from, h), ang = Math.atan2(dy, dx);
        ctx.beginPath(); ctx.moveTo(hx, hy); ctx.arc(hx, hy, r, ang, ang + Math.PI / 2); ctx.closePath();
        ctx.strokeStyle = '#7d8790'; ctx.stroke();
      }
    }
  }

  // swing: {hinge, r, from, to}; one of from / to lies along the wall (closed leaf), the other is where the door opens
  drawSketchDoor(ctx, { swing: { hinge: [x, y], r, from, to }, tag }) {
    const unit = (a) => [Math.round(Math.cos(a)), Math.round(Math.sin(a))];
    const wallAlong = (a) => {
      const [ux, uy] = unit(a), mx = x + (ux * r) / 2, my = y + (uy * r) / 2, i = ux ? 1 : 0; // i: the axis that is constant along the wall
      return (this.app.house.sketch || []).find((w) => w.tag === tag && w.line && w.thick >= 15 && Math.abs(w.line[0][i] - w.line[1][i]) < 1 &&
        Math.abs(w.line[0][i] - [mx, my][i]) <= 12 && [mx, my][1 - i] >= Math.min(w.line[0][1 - i], w.line[1][1 - i]) && [mx, my][1 - i] <= Math.max(w.line[0][1 - i], w.line[1][1 - i]));
    };
    const fromWall = wallAlong(from), wall = fromWall || wallAlong(to);
    const [closed, open] = fromWall || !wall ? [from, to] : [to, from];
    const h = (wall ? wall.thick : 20) / 2, [ux, uy] = unit(closed), [vx, vy] = unit(open);
    const p = (u, v) => this.toScreen([x + ux * u + vx * v, y + uy * u + vy * v]);
    const path = (pts) => { ctx.beginPath(); pts.forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b))); ctx.closePath(); };
    ctx.save(); ctx.setLineDash([]); ctx.lineWidth = 1;
    if (wall) { path([p(0, -h), p(r, -h), p(r, h), p(0, h)]); ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.strokeStyle = '#3c3f42'; ctx.stroke(); }
    const [hx, hy] = p(0, h), a1 = Math.atan2(uy, ux), a2 = Math.atan2(vy, vx);
    ctx.beginPath(); ctx.moveTo(hx, hy); ctx.arc(hx, hy, r * this.scale, a1, a2, ux * vy - uy * vx < 0); ctx.closePath();
    ctx.strokeStyle = '#7d8790'; ctx.stroke(); ctx.restore();
  }

  drawDimension(ctx, a, b, offset, color, bold) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 0.5) return;
    const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
    const A = this.toScreen([a[0] + nx * offset, a[1] + ny * offset]), B = this.toScreen([b[0] + nx * offset, b[1] + ny * offset]);
    ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = bold ? 2 : 1;
    ctx.beginPath(); ctx.moveTo(...A); ctx.lineTo(...B); ctx.stroke();
    for (const P of [A, B]) { ctx.beginPath(); ctx.arc(P[0], P[1], 2.5, 0, Math.PI * 2); ctx.fill(); }
    const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2;
    let ang = Math.atan2(B[1] - A[1], B[0] - A[0]);
    if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;
    ctx.save(); ctx.translate(mx, my); ctx.rotate(ang);
    const k = this.fontScale || 1; ctx.font = `${bold ? 'bold ' : ''}${(bold ? 14 : 11) * k}px Arial`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    const s = L.toFixed(1);
    const tw = ctx.measureText(s).width;
    ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(-tw / 2 - 2, -16 * k, tw + 4, 14 * k);
    ctx.fillStyle = color; ctx.fillText(s, 0, -3 * k);
    ctx.restore();
  }

  // ---------- hit testing & snapping ----------
  hit([x, y]) {
    const inside = (pts) => {
      let c = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
      }
      return c;
    };
    const area = (it) => { const d = it.data; return (d.width || 1e6) * (d.depth || 1e6); };
    const furn = this.app.furniture.filter((it) => inside(it.footprint())).sort((a, b) => area(a) - area(b));
    if (furn.length) return furn[0];
    return this.app.walls.find((w) => inside(w.footprint())) || this.app.rooms.find((r) => inside(r.footprint())) || null;
  }

  snap(p) {
    const tol = 10 / this.scale;
    let best = null, bd = tol;
    const consider = (q) => { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < bd) { bd = d; best = q; } };
    for (const it of this.app.items.values()) for (const q of it.footprint()) consider(q);
    return best ? [...best] : p;
  }

  // ---------- interaction ----------
  bindPointer() {
    const c = this.canvas;
    let drag = null;
    // touch screens: one finger pans (or moves the item that is already selected), two fingers pinch to zoom and pan
    const fingers = new Map();
    const two = () => { const [a, b] = [...fingers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
    const lift = (e) => fingers.delete(e.pointerId);
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [px, py] = this.toPlan(e.offsetX, e.offsetY), k = Math.exp(-e.deltaY * 0.0015);
      this.scale *= k;
      this.ox = e.offsetX - px * this.scale; this.oy = e.offsetY - py * this.scale;
      this.draw();
    }, { passive: false });
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      const p = this.toPlan(e.offsetX, e.offsetY);
      const touch = e.pointerType === 'touch';
      if (touch) {
        fingers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
        if (fingers.size > 1) {
          if (!drag?.moved) drag = { kind: 'pinch', last: two() }; // a second finger while nothing was moved yet
          return;
        }
      }
      if (e.button === 2 || e.button === 1) { drag = { kind: 'pan', sx: e.offsetX, sy: e.offsetY, ox: this.ox, oy: this.oy }; return; }
      if (this.mode === 'measure') { const a = this.snap(p); this.measure = { a, b: a }; drag = { kind: 'measure' }; this.draw(); return; }
      const sel = this.app.selected;
      if (sel?.constructor.type === 'room') {
        const i = sel.data.points.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 8 / this.scale);
        if (i >= 0) { drag = { kind: 'vertex', room: sel, i }; return; }
      }
      const it = this.hit(p);
      // a finger on anything that is not selected yet drags the view; a tap (no movement) selects it on release
      if (touch && (!it || it !== sel || it.constructor.type === 'room')) { drag = { kind: 'pan', sx: e.offsetX, sy: e.offsetY, ox: this.ox, oy: this.oy, tap: { it } }; return; }
      this.app.select(it);
      if (!it) return;
      if (it.constructor.type === 'wall') drag = { kind: 'wall', it, start: p, done: 0 };
      else if (it.constructor.type !== 'room') drag = { kind: 'item', it, start: p, x: it.data.x, y: it.data.y };
    });
    c.addEventListener('pointermove', async (e) => {
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (!drag) return;
      if (drag.kind === 'pinch') {
        if (fingers.size < 2) return;
        const m = two(), [px, py] = this.toPlan(drag.last.x, drag.last.y);
        this.scale *= m.d / drag.last.d;
        this.ox = m.x - px * this.scale; this.oy = m.y - py * this.scale;
        drag.last = m; this.draw();
        return;
      }
      if (drag.tap) {
        if (Math.hypot(e.offsetX - drag.sx, e.offsetY - drag.sy) < 8) return; // a finger is never perfectly still
        drag.tap = null;
      }
      const p = this.toPlan(e.offsetX, e.offsetY), snap = (v) => Math.round(v * 2) / 2;
      if (drag.kind === 'pan') { this.ox = drag.ox + e.offsetX - drag.sx; this.oy = drag.oy + e.offsetY - drag.sy; this.draw(); }
      else if (drag.kind === 'measure') { this.measure.b = this.snap(p); this.draw(); }
      else if (drag.kind === 'item') {
        drag.it.data.x = snap(drag.x + p[0] - drag.start[0]);
        drag.it.data.y = snap(drag.y + p[1] - drag.start[1]);
        drag.it.place(); drag.moved = true; this.draw();
      } else if (drag.kind === 'vertex') {
        drag.room.data.points[drag.i] = this.snap([snap(p[0]), snap(p[1])]);
        drag.moved = true; this.draw();
      } else if (drag.kind === 'wall' && !this.busy) {
        const [dx, dy] = drag.it.dir();
        const want = snap((p[0] - drag.start[0]) * -dy + (p[1] - drag.start[1]) * dx);
        if (want === drag.done) return;
        this.busy = true;
        await moveWall(this.app, drag.it, want - drag.done);
        drag.done = want; this.busy = false;
        this.hint.textContent = `הקיר הוזז ${want.toFixed(1)} ס"מ`;
        this.draw();
      }
    });
    c.addEventListener('pointercancel', (e) => { lift(e); drag = null; });
    c.addEventListener('pointerup', async (e) => {
      lift(e);
      const d = drag; drag = null;
      if (d?.tap) this.app.select(d.tap.it);
      if (!d?.moved) return;
      if (d.kind === 'item') await this.app.update(d.it, { rebuild: false });
      if (d.kind === 'vertex') await this.app.update(d.room);
    });
  }

  async onKey(e) {
    if (!this.isOpen) return;
    const it = this.app.selected;
    if (e.key === 'Escape') { this.measure = null; this.draw(); return; }
    if (!it || ['wall', 'room'].includes(it.constructor.type)) return;
    if (e.key === 'Delete') { this.app.removeItem(it); return; }
    const step = e.shiftKey ? 10 : 1;
    const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!mv) return;
    e.preventDefault();
    it.data.x += mv[0]; it.data.y += mv[1];
    await this.app.update(it, { rebuild: false });
  }

  // ---------- print ----------
  print() {
    const keep = [this.scale, this.ox, this.oy], sel = this.app.selected;
    const W = 3508, H = 2480; // A4 landscape at 300 dpi
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const pts = this.app.lots.flatMap((l) => l.points), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    this.scale = Math.min(W / (Math.max(...xs) - Math.min(...xs) + 300), H / (Math.max(...ys) - Math.min(...ys) + 300));
    this.ox = W / 2 - ((Math.min(...xs) + Math.max(...xs)) / 2) * this.scale;
    this.oy = H / 2 - ((Math.min(...ys) + Math.max(...ys)) / 2) * this.scale;
    this.app.selected = null;
    this.fontScale = 3.2;
    this.draw(c.getContext('2d'), true);
    this.fontScale = 1;
    this.app.selected = sel;
    [this.scale, this.ox, this.oy] = keep;
    const win = open('', '_blank');
    if (!win) return;
    win.document.write(`<!doctype html><title>תוכנית קומה</title><style>@page{size:A4 landscape;margin:8mm}body{margin:0}img{width:100%}</style><img src="${c.toDataURL('image/png')}" onload="setTimeout(()=>print(),300)">`);
    win.document.close();
  }
}
