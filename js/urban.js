// Mancha urbana real: zonas residenciales, comerciales e industriales de OpenStreetMap, sacadas de las
// teselas vectoriales de OpenFreeMap (las mismas del mapa, gratis y sin clave). Sirve para cualquier ciudad.
// Cada tesela se convierte en una rejilla de 128 × 128 celdas (≈ 300 m a z10) y se guarda en el móvil.
import * as store from './store.js';

const Z = 12, N = 32;   // tesela z12 ≈ 7 km → celdas de ≈ 230 m
const TILEJSON = 'https://tiles.openfreemap.org/planet';
let tileUrl = null;

// ---------- Lector mínimo de teselas vectoriales (Mapbox Vector Tile, protobuf) ----------
function reader(buf) {
  let p = 0;
  const varint = () => { let r = 0, s = 0, b; do { b = buf[p++]; r += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80); return r; };
  const skip = w => { if (w === 0) varint(); else if (w === 1) p += 8; else if (w === 2) p += varint(); else if (w === 5) p += 4; };
  return { varint, skip, get pos() { return p; }, set pos(v) { p = v; }, end: buf.length, buf };
}
const utf8 = new TextDecoder();
function* fields(buf, from = 0, to = buf.length) {
  const r = reader(buf); r.pos = from;
  while (r.pos < to) {
    const tag = r.varint(), f = tag >> 3, w = tag & 7;
    if (w === 2) { const len = r.varint(), s = r.pos; r.pos += len; yield [f, w, s, s + len]; }
    else if (w === 0) yield [f, w, r.varint()];
    else r.skip(w);
  }
}
const packed = (buf, s, e) => { const out = [], r = reader(buf); r.pos = s; while (r.pos < e) out.push(r.varint()); return out; };

// Longitud de calles (km por celda) de una tesela, en una rejilla N × N. Clases de OpenMapTiles:
// minor = calles residenciales y urbanas; tertiary/secondary/primary = carreteras y avenidas.
const STREETS = /^(minor|service|tertiary|secondary|primary)$/;
export function streetGrid(buf, tileKm) {
  const g = new Float32Array(N * N);
  for (const [f, , s, e] of fields(buf)) {
    if (f !== 3) continue;
    let name = '', extent = 4096; const keys = [], vals = [], feats = [];
    for (const [h, w, a, b] of fields(buf, s, e)) {
      if (h === 1) name = utf8.decode(buf.subarray(a, b));
      else if (h === 2) feats.push([a, b]);
      else if (h === 3) keys.push(utf8.decode(buf.subarray(a, b)));
      else if (h === 4) { let v = null; for (const [k, , c, d] of fields(buf, a, b)) if (k === 1) v = utf8.decode(buf.subarray(c, d)); vals.push(v); }
      else if (h === 5 && w === 0) extent = a;
    }
    if (name !== 'transportation') continue;
    const ci = keys.indexOf('class');
    for (const [a, b] of feats) {
      let tags = [], type = 0, geom = null;
      for (const [h, w, c, d] of fields(buf, a, b)) {
        if (h === 2) tags = packed(buf, c, d); else if (h === 3 && w === 0) type = c; else if (h === 4) geom = packed(buf, c, d);
      }
      if (type !== 2 || !geom) continue;
      let cls = null; for (let i = 0; i < tags.length; i += 2) if (tags[i] === ci) cls = vals[tags[i + 1]];
      if (!STREETS.test(cls ?? '')) continue;
      let x = 0, y = 0, px = 0, py = 0;
      for (let i = 0; i < geom.length;) {
        const cmd = geom[i] & 7, cnt = geom[i] >> 3; i++;
        for (let k = 0; k < cnt; k++) {
          const dx = geom[i++], dy = geom[i++];
          x += (dx >> 1) ^ -(dx & 1); y += (dy >> 1) ^ -(dy & 1);
          if (cmd === 2) {   // tramo (px,py)→(x,y): su longitud se reparte entre las celdas que cruza
            const len = Math.hypot(x - px, y - py) / extent, steps = Math.max(1, Math.ceil(len * N * 2));
            for (let t = 0; t < steps; t++) {
              const u = (px + (x - px) * (t + 0.5) / steps) / extent, v = (py + (y - py) * (t + 0.5) / steps) / extent;
              if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
              g[Math.floor(v * N) * N + Math.floor(u * N)] += len / steps * tileKm;
            }
          }
          px = x; py = y;
        }
      }
    }
  }
  return g;
}

const tileOf = ([lon, lat], z = Z) => {
  const n = 2 ** z, la = lat * Math.PI / 180;
  return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * n];
};
const tileKmAt = lat => 40075 * Math.cos(lat * Math.PI / 180) / 2 ** Z;
const mem = new Map();
// Rejilla de calles de una tesela (en metros por celda, 0–255), guardada en el móvil.
async function tile(x, y, lat) {
  const k = `${Z}/${x}/${y}`;
  if (mem.has(k)) return mem.get(k);
  const p = (async () => {
    const saved = await store.get('urban:' + k);
    if (saved) return saved;
    tileUrl ??= (await (await fetch(TILEJSON)).json()).tiles[0];
    const r = await fetch(tileUrl.replace('{z}', Z).replace('{x}', x).replace('{y}', y));
    if (r.status === 404 || r.status === 204) return new Uint8Array(N * N);        // mar o sin datos
    if (!r.ok) throw new Error('teselas');
    const g = streetGrid(new Uint8Array(await r.arrayBuffer()), tileKmAt(lat));
    const q = Uint8Array.from(g, v => Math.min(255, Math.round(v * 100)));          // decenas de metros
    await store.set('urban:' + k, q);
    return q;
  })();
  mem.set(k, p); p.catch(() => mem.delete(k));
  return p;
}

// Zona urbana alrededor de start: celdas con mucha calle alrededor (≥ DENS km de calle por km² en ~1 km a la
// redonda). Una ciudad tiene 15–25 km/km²; un pueblo pequeño, una urbanización suelta o un parque como Collserola,
// muy pocos. Vale para cualquier ciudad de España. Fuera del radio cargado, has() devuelve null.
export const DENS = 9;
// Las manchas más pequeñas que esto (km²) son pueblos: se cruzan sin problema y no cuentan como ciudad.
export const MIN_AREA = 4;
export async function urbanArea(start, radiusKm, onTile = () => {}) {
  const [cx, cy] = tileOf(start), span = radiusKm / tileKmAt(start[1]);
  const x0 = Math.floor(cx - span), x1 = Math.floor(cx + span), y0 = Math.floor(cy - span), y1 = Math.floor(cy + span);
  const W = (x1 - x0 + 1) * N, H = (y1 - y0 + 1) * N, raw = new Float32Array(W * H);
  const list = [];
  for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) list.push([tx, ty]);
  let done = 0;
  const gs = await Promise.all(list.map(([tx, ty]) => tile(tx, ty, start[1]).then(g => { onTile(++done, list.length); return g; })));
  for (const [i, [tx, ty]] of list.entries())
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) raw[((ty - y0) * N + r) * W + (tx - x0) * N + c] = gs[i][r * N + c] / 100;
  const cellKm = tileKmAt(start[1]) / N, R = Math.max(1, Math.round(0.5 / cellKm));
  const S = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += raw[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } }
  const dense = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = Math.max(0, x - R), b = Math.max(0, y - R), c = Math.min(W, x + R + 1), d = Math.min(H, y + R + 1);
    const km = S[d * (W + 1) + c] - S[b * (W + 1) + c] - S[d * (W + 1) + a] + S[b * (W + 1) + a];
    dense[y * W + x] = km / ((c - a) * (d - b) * cellKm * cellKm) >= DENS ? 1 : 0;
  }
  // Tamaño de cada mancha (4 vecinos): así se distingue una ciudad de un pueblo.
  const lab = new Int32Array(W * H), areas = [0], st = [];
  for (let i = 0; i < W * H; i++) if (dense[i] && !lab[i]) {
    const id = areas.length; let n = 0; lab[i] = id; st.push(i);
    while (st.length) { const j = st.pop(); n++; const x = j % W, y = (j - x) / W;
      for (const k of [x > 0 ? j - 1 : -1, x < W - 1 ? j + 1 : -1, y > 0 ? j - W : -1, y < H - 1 ? j + W : -1])
        if (k >= 0 && dense[k] && !lab[k]) { lab[k] = id; st.push(k); } }
    areas.push(n * cellKm * cellKm);
  }
  const at = p => { const [tx, ty] = tileOf(p), x = Math.floor((tx - x0) * N), y = Math.floor((ty - y0) * N);
    return x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1; };
  const area = p => { const i = at(p); return i < 0 ? null : areas[lab[i]]; };
  const has = (p, min = MIN_AREA) => { const i = at(p); return i < 0 ? null : lab[i] > 0 && areas[lab[i]] >= min; };
  const density = p => { const [tx, ty] = tileOf(p), x = Math.floor((tx - x0) * N), y = Math.floor((ty - y0) * N);
    if (x < 0 || y < 0 || x >= W || y >= H) return null;
    const a = Math.max(0, x - R), b = Math.max(0, y - R), c = Math.min(W, x + R + 1), d = Math.min(H, y + R + 1);
    return (S[d * (W + 1) + c] - S[b * (W + 1) + c] - S[d * (W + 1) + a] + S[b * (W + 1) + a]) / ((c - a) * (d - b) * cellKm * cellKm); };
  return { has, area, density, cellKm, tiles: list.length };
}
