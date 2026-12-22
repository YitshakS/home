// Conventional plan symbols for furniture (beds, sofas, chairs, tables, fridge, hob, toilet...), drawn in the item's own frame:
// x along its width, y along its depth, the back / head at -y. Anything not recognised keeps the plain rectangle (see PlanView2D).
const INK = '#5b6168', FILL = '#fbfaf6', SOFT = '#e4e1d8';

// name -> drawing function(ctx, w, d, line); the first matching rule wins. `null` draws nothing (a part hidden under another symbol)
const RULES = [
  [/כסא - כרית/, null],
  [/קומותיים/, bed.bind(null, 'bunk')],
  [/מיט(ה|ת)|bed/i, bed.bind(null, 'bed')],
  [/ספה|sofa/i, sofa],
  [/כורסה/, sofa],
  [/כסא - מסגרת/, chair],
  [/כסא בר/, stool],
  [/שולחן/, table],
  [/מקרר שארפ - גוף/, fridge],
  [/כיריים/, hob],
  [/ארון כיור/, sink],
  [/תנור בילד-אין/, oven],
  [/אסלה/, toilet],
  [/פח אשפה/, bin],
  [/קורולה/, car],
];

export function drawSymbol(ctx, it, toScreen, scale) {
  const d = it.data, name = d.name || '';
  if (it.splitBed) { // a Jewish bed: two single beds side by side (the gap shows when it is pulled apart)
    const [sx, sy] = toScreen([d.x, d.y]);
    for (const h of it.halves()) {
      ctx.save();
      ctx.translate(sx, sy); ctx.rotate(d.angle || 0); ctx.scale(scale, scale); ctx.translate(h.cx, 0);
      ctx.lineJoin = 'round'; ctx.strokeStyle = INK; ctx.fillStyle = FILL; ctx.lineWidth = 1 / scale;
      bed('bed', ctx, h.w, d.depth, (px) => { ctx.lineWidth = px / scale; });
      ctx.restore();
    }
    return true;
  }
  const rule = RULES.find(([re]) => re.test(name)) || (d.type === 'bar-stool-v1' ? [0, stool] : d.type === 'wc-hung' ? [0, toilet] : d.type === 'armchair' ? [0, sofa] : null);
  if (!rule || !d.width || !d.depth) return false;
  if (rule[1] === null) return true;
  const [sx, sy] = toScreen([d.x, d.y]);
  ctx.save();
  // this toilet model has its cistern / back at +y (the symbol convention is -y), so its symbol is turned half a circle
  ctx.translate(sx, sy); ctx.rotate((d.angle || 0) + (/sensia-wall-hung-toilet/.test(d.model || '') ? Math.PI : 0)); ctx.scale(scale, scale);
  ctx.lineJoin = 'round'; ctx.strokeStyle = INK; ctx.fillStyle = FILL;
  const line = (px) => { ctx.lineWidth = px / scale; };
  line(1);
  rule[1](ctx, d.width, d.depth, line);
  ctx.restore();
  return true;
}

function rrect(ctx, x, y, w, h, r, fill = true) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  if (fill) ctx.fill();
  ctx.stroke();
}

// bed: outline, a pillow per sleeper at the head, the blanket fold line; bunk: double outline and a ladder along one side
function bed(kind, ctx, w, d, line) {
  const x = -w / 2, y = -d / 2;
  rrect(ctx, x, y, w, d, 4);
  if (kind === 'bunk') { line(0.8); rrect(ctx, x + 5, y + 5, w - 10, d - 10, 3, false); }
  ctx.fillStyle = SOFT; line(0.8);
  const n = w > 110 ? 2 : 1, slot = (w - 10) / n, pw = Math.min(55, slot - 8), ph = Math.min(32, d * 0.16);
  for (let i = 0; i < n; i++) rrect(ctx, x + 5 + slot * i + (slot - pw) / 2, y + 10, pw, ph, 4);
  ctx.beginPath(); ctx.moveTo(x + 3, y + d * 0.42); ctx.lineTo(x + w - 3, y + d * 0.42); ctx.stroke();
  if (kind === 'bunk') {
    const lx = x + w - 11;
    ctx.beginPath(); ctx.moveTo(lx, y + d * 0.5); ctx.lineTo(lx, y + d - 6); ctx.moveTo(lx + 7, y + d * 0.5); ctx.lineTo(lx + 7, y + d - 6);
    for (let t = y + d * 0.5 + 8; t < y + d - 8; t += 14) { ctx.moveTo(lx, t); ctx.lineTo(lx + 7, t); }
    ctx.stroke();
  }
}

// sofa / armchair: arms on the sides, a back rest, one seat cushion per ~60 cm
function sofa(ctx, w, d, line) {
  const x = -w / 2, y = -d / 2, arm = Math.min(14, w * 0.12), back = Math.min(18, d * 0.22);
  rrect(ctx, x, y, w, d, 6);
  line(0.8); ctx.fillStyle = SOFT;
  rrect(ctx, x, y, w, back, 5);
  rrect(ctx, x, y + back * 0.6, arm, d - back * 0.6, 5);
  rrect(ctx, x + w - arm, y + back * 0.6, arm, d - back * 0.6, 5);
  const n = Math.max(1, Math.round((w - 2 * arm) / 65)), cw = (w - 2 * arm) / n;
  ctx.beginPath();
  for (let i = 1; i < n; i++) { ctx.moveTo(x + arm + cw * i, y + back); ctx.lineTo(x + arm + cw * i, y + d - 2); }
  ctx.stroke();
}

function chair(ctx, w, d, line) {
  const x = -w / 2, y = -d / 2;
  rrect(ctx, x, y, w, d, 4);
  line(2); ctx.beginPath(); ctx.moveTo(x + 2, y + 1.5); ctx.lineTo(x + w - 2, y + 1.5); ctx.stroke();
}

function stool(ctx, w, d) {
  ctx.beginPath(); ctx.ellipse(0, 0, w / 2, d / 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.ellipse(0, 0, w / 3.2, d / 3.2, 0, 0, Math.PI * 2); ctx.stroke();
}

function table(ctx, w, d, line) {
  const x = -w / 2, y = -d / 2;
  rrect(ctx, x, y, w, d, 3);
  line(0.7); rrect(ctx, x + 4, y + 4, w - 8, d - 8, 2, false);
}

function fridge(ctx, w, d, line) {
  const x = -w / 2, y = -d / 2;
  rrect(ctx, x, y, w, d, 2);
  line(0.8); ctx.beginPath(); ctx.moveTo(x, y + d * 0.2); ctx.lineTo(x + w, y + d * 0.2); ctx.moveTo(x + w / 2, y + d * 0.2); ctx.lineTo(x + w / 2, y + d); ctx.stroke();
}

function hob(ctx, w, d, line) {
  const x = -w / 2, y = -d / 2;
  rrect(ctx, x, y, w, d, 2);
  line(0.8);
  const r = Math.min(w, d) * 0.2;
  for (const [cx, cy] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) {
    ctx.beginPath(); ctx.arc(cx * w, cy * d, r, 0, Math.PI * 2); ctx.stroke();
  }
}

function sink(ctx, w, d, line) {
  const x = -w / 2, y = -d / 2;
  rrect(ctx, x, y, w, d, 2);
  line(0.9); ctx.fillStyle = SOFT;
  rrect(ctx, x + w * 0.12, y + d * 0.2, w * 0.76, d * 0.62, 6);
  ctx.beginPath(); ctx.arc(0, y + d * 0.11, 2.2, 0, Math.PI * 2); ctx.stroke();
}

function oven(ctx, w, d, line) {
  const x = -w / 2, y = -d / 2;
  rrect(ctx, x, y, w, d, 2);
  line(0.8); rrect(ctx, x + w * 0.15, y + d * 0.15, w * 0.7, d * 0.7, 2, false);
}

function toilet(ctx, w, d, line) {
  const x = -w / 2, y = -d / 2, tank = d * 0.28;
  rrect(ctx, x, y, w, tank, 2);
  line(1); ctx.beginPath(); ctx.ellipse(0, y + tank + (d - tank) / 2 - 0.5, w / 2, (d - tank) / 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  line(0.7); ctx.beginPath(); ctx.ellipse(0, y + tank + (d - tank) / 2 - 0.5, w / 3, (d - tank) / 2.7, 0, 0, Math.PI * 2); ctx.stroke();
}

function bin(ctx, w, d) {
  ctx.beginPath(); ctx.ellipse(0, 0, w / 2, d / 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.ellipse(0, 0, w / 3.5, d / 3.5, 0, 0, Math.PI * 2); ctx.stroke();
}

function car(ctx, w, d, line) {
  const x = -w / 2, y = -d / 2;
  rrect(ctx, x, y, w, d, Math.min(w, d) * 0.12);
  line(0.9); ctx.fillStyle = SOFT;
  rrect(ctx, x + w * 0.1, y + d * 0.2, w * 0.8, d * 0.2, 4);
  rrect(ctx, x + w * 0.1, y + d * 0.68, w * 0.8, d * 0.12, 4);
  ctx.beginPath(); ctx.moveTo(x + w * 0.1, y + d * 0.4); ctx.lineTo(x + w * 0.1, y + d * 0.68); ctx.moveTo(x + w * 0.9, y + d * 0.4); ctx.lineTo(x + w * 0.9, y + d * 0.68); ctx.stroke();
}
