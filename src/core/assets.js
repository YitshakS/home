// Assets are embedded in the built page as one JSON map: path -> text (OBJ/MTL) or data URL (images).
let map = {};

export function setAssets(m) { map = m || {}; }

export function addAssets(m) { Object.assign(map, m); }

export function assetText(path) {
  const v = map[path];
  if (v === undefined) throw new Error(`missing asset ${path}`);
  return v;
}

// URL for an image (data URL); unknown paths are returned unchanged
export function assetURL(path) {
  const clean = path.replace(/\\/g, '/').replace(/^\.\//, '');
  return map[clean] ?? path;
}

// add a side file (a script next to the page); resolves to false when it is not there
export const loadScript = (src) => new Promise((done) => {
  const s = document.createElement('script');
  s.src = src;
  s.onload = () => done(true);
  s.onerror = () => done(false);
  document.head.appendChild(s);
});
