// Mancha urbana real: zonas residenciales, comerciales e industriales de OpenStreetMap, sacadas de las
// teselas vectoriales de OpenFreeMap (las mismas del mapa, gratis y sin clave). Sirve para cualquier ciudad.
// Cada tesela se convierte en una rejilla de 128 × 128 celdas (≈ 300 m a z10) y se guarda en el móvil.
import * as store from './store.js';

const Z = 10, N = 128, URBAN = /^(residential|commercial|industrial|retail)$/;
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

// Polígonos (anillos en coordenadas de tesela 0..extent) de la capa landuse con clase urbana.
export function urbanPolygons(buf) {
  const polys = [];
  for (const [f, , s, e] of fields(buf)) {
    if (f !== 3) continue;
    let name = '', extent = 4096; const keys = [], vals = [], feats = [];
    for (const [g, w, a, b] of fields(buf, s, e)) {
      if (g === 1) name = utf8.decode(buf.subarray(a, b));
      else if (g === 2) feats.push([a, b]);
      else if (g === 3) keys.push(utf8.decode(buf.subarray(a, b)));
      else if (g === 4) { let v = null; for (const [h, , c, d] of fields(buf, a, b)) if (h === 1) v = utf8.decode(buf.subarray(c, d)); vals.push(v); }
      else if (g === 5 && w === 0) extent = a;
    }
    if (name !== 'landuse') continue;
    const ci = keys.indexOf('class');
    for (const [a, b] of feats) {
      let tags = [], type = 0, geom = null;
      for (const [h, w, c, d] of fields(buf, a, b)) {
        if (h === 2) tags = packed(buf, c, d); else if (h === 3 && w === 0) type = c; else if (h === 4) geom = packed(buf, c, d);
      }
      if (type !== 3 || !geom) continue;
      let cls = null; for (let i = 0; i < tags.length; i += 2) if (tags[i] === ci) cls = vals[tags[i + 1]];
      if (!URBAN.test(cls ?? '')) continue;
      const rings = []; let x = 0, y = 0, ring = null;
      for (let i = 0; i < geom.length;) {
        const cmd = geom[i] & 7, cnt = geom[i] >> 3; i++;
        if (cmd === 7) { if (ring) rings.push(ring); ring = null; continue; }
        for (let k = 0; k < cnt; k++) {
          const dx = geom[i++], dy = geom[i++];
          x += (dx >> 1) ^ -(dx & 1); y += (dy >> 1) ^ -(dy & 1);
          if (cmd === 1) { if (ring) rings.push(ring); ring = [[x / extent, y / extent]]; } else ring.push([x / extent, y / extent]);
        }
      }
      if (ring) rings.push(ring);
      polys.push(rings);
    }
  }
  return polys;
}

// Rellena los polígonos en una rejilla N × N (regla par-impar por filas).
function rasterize(polys) {
  const g = new Uint8Array(N * N);
  for (const rings of polys) for (let row = 0; row < N; row++) {
    const yc = (row + 0.5) / N, xs = [];
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [x1, y1] = r[i], [x2, y2] = r[j];
      if ((y1 > yc) !== (y2 > yc)) xs.push(x1 + (yc - y1) / (y2 - y1) * (x2 - x1));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil(xs[k] * N - 0.5)), c1 = Math.min(N - 1, Math.floor(xs[k + 1] * N - 0.5));
      for (let c = c0; c <= c1; c++) g[row * N + c] = 1;
    }
  }
  return g;
}

const tileOf = ([lon, lat], z = Z) => {
  const n = 2 ** z, la = lat * Math.PI / 180;
  return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * n];
};
const mem = new Map();
async function tile(x, y) {
  const k = `${Z}/${x}/${y}`;
  if (mem.has(k)) return mem.get(k);
  const p = (async () => {
    const saved = await store.get('urban:' + k);
    if (saved) return saved;
    tileUrl ??= (await (await fetch(TILEJSON)).json()).tiles[0];
    const r = await fetch(tileUrl.replace('{z}', Z).replace('{x}', x).replace('{y}', y));
    if (!r.ok) throw new Error('teselas');
    const g = rasterize(urbanPolygons(new Uint8Array(await r.arrayBuffer())));
    await store.set('urban:' + k, g);
    return g;
  })();
  mem.set(k, p); p.catch(() => mem.delete(k));
  return p;
}

// Zona urbana alrededor de start (radio en km). Solo cuenta como ciudad lo que tiene mucha superficie
// urbanizada alrededor (≥ 45 % en ~1 km a la redonda): así un pueblo pequeño o una urbanización suelta no frenan
// la ruta, y los parques grandes dentro de la ciudad (Collserola, Montjuïc) tampoco son ciudad.
export async function urbanArea(start, radiusKm) {
  const [cx, cy] = tileOf(start), span = radiusKm / (40075 * Math.cos(start[1] * Math.PI / 180) / 2 ** Z);
  const x0 = Math.floor(cx - span), x1 = Math.floor(cx + span), y0 = Math.floor(cy - span), y1 = Math.floor(cy + span);
  const W = (x1 - x0 + 1) * N, H = (y1 - y0 + 1) * N, raw = new Uint8Array(W * H);
  const list = [];
  for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) list.push([tx, ty]);
  const gs = await Promise.all(list.map(([tx, ty]) => tile(tx, ty)));
  for (const [i, [tx, ty]] of list.entries()) {
    const g = gs[i];
    for (let r = 0; r < N; r++) raw.set(g.subarray(r * N, r * N + N), ((ty - y0) * N + r) * W + (tx - x0) * N);
  }
  // Densidad urbana en una ventana de (2R+1)² celdas (tabla de sumas acumuladas).
  const cellKm = 40075 * Math.cos(start[1] * Math.PI / 180) / 2 ** Z / N, R = Math.max(1, Math.round(1 / cellKm));
  const S = new Uint32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += raw[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } }
  const dense = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = Math.max(0, x - R), b = Math.max(0, y - R), c = Math.min(W, x + R + 1), d = Math.min(H, y + R + 1);
    const sum = S[d * (W + 1) + c] - S[b * (W + 1) + c] - S[d * (W + 1) + a] + S[b * (W + 1) + a];
    dense[y * W + x] = raw[y * W + x] && sum >= 0.45 * (c - a) * (d - b) ? 1 : 0;
  }
  const at = p => { const [tx, ty] = tileOf(p), x = Math.floor((tx - x0) * N), y = Math.floor((ty - y0) * N);
    return x >= 0 && y >= 0 && x < W && y < H ? dense[y * W + x] === 1 : false; };
  return { has: at, cellKm, W, H, dense };
}
