// Planificador de rutas: genera candidatas con BRouter, las puntúa (terreno, tráfico, ciudad, ida y vuelta,
// carreteras que ya usas) y propone primero tus propias salidas de Strava cuando encajan con la sesión.
import { hav, detectClimbs, detectFlats, speedAt, climbMinutes, reverse } from './climbs.js';
import { WORKOUTS, buildSession } from './workouts.js';

const BROUTER = 'https://brouter.de/brouter';
export const SPEED = 25;                                    // km/h medios estimados en llano
export const estMinutes = (km, up) => Math.round((km / SPEED + up / 1000 * 0.35) * 60);

// ---------- Geometría ----------
const R = 6371, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
export function dest([lon, lat], bearing, km) {
  const d = km / R, b = rad(bearing), f1 = rad(lat), l1 = rad(lon);
  const f2 = Math.asin(Math.sin(f1) * Math.cos(d) + Math.cos(f1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(f1), Math.cos(d) - Math.sin(f1) * Math.sin(f2));
  return [+deg(l2).toFixed(5), +deg(f2).toFixed(5)];
}
const bearing = ([a, b], [c, d]) => (deg(Math.atan2(Math.sin(rad(c - a)) * Math.cos(rad(d)),
  Math.cos(rad(b)) * Math.sin(rad(d)) - Math.sin(rad(b)) * Math.cos(rad(d)) * Math.cos(rad(c - a)))) + 360) % 360;
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Sesión → terreno ----------
export function terrainFor(id) {
  if (!id) return 'any';
  const w = WORKOUTS[id];
  if (w.climb) return 'climb';
  return ['thr', 'hi', 'test'].includes(w.kind) || ['ss', 'tempo'].includes(id) ? 'flat' : 'any';
}
// Serie más larga (bloques seguidos por encima del 80 % FTP) y su potencia media.
export function sessionNeed(session, profile) {
  const kg = (+profile.answers?.weight || 72) + 9, ftp = profile.ftp || 200;
  if (!session) return { min: 0, watts: Math.round(ftp * 0.7), kg, n: 0 };
  let best = { min: 0, pct: 0 }, cur = { min: 0, w: 0 }, n = 0;
  for (const b of buildSession(session.id, session.min)) {
    if (b.pct >= 80) { if (!cur.min) n++; cur.min += b.min; cur.w += b.min * b.pct; if (cur.min > best.min) best = { min: cur.min, pct: cur.w / cur.min }; }
    else cur = { min: 0, w: 0 };
  }
  return { min: Math.round(best.min), watts: Math.round(ftp * (best.pct || 70) / 100), kg, n };
}

// ---------- BRouter (servidor público: una petición cada vez, o corta las que se solapan) ----------
let queue = Promise.resolve();
function brouter(points, profile = 'fastbike-lowtraffic') {
  const run = () => brouterNow(points, profile);
  const p = queue.then(run, run); queue = p.catch(() => {}); return p;
}
// Calles urbanas y carreteras con tráfico, a partir de las etiquetas de OpenStreetMap de cada tramo.
const URBAN = /highway=(residential|living_street|pedestrian|service|footway|path|steps|cycleway)\b|maxspeed=(10|20|30)\b/;
const TRAFFIC = /highway=(trunk|trunk_link|primary|primary_link)\b/;
async function brouterNow(points, profile) {
  const url = `${BROUTER}?lonlats=${points.map(p => p.join(',')).join('|')}&profile=${profile}&alternativeidx=0&format=geojson`;
  for (let k = 0; ; k++) {
    const r = await fetch(url);
    if (r.ok) {
      const f = (await r.json()).features[0], m = f.properties.messages ?? [];
      const iD = m[0]?.indexOf('Distance'), iT = m[0]?.indexOf('WayTags');
      let urban = 0, traffic = 0;
      for (const row of m.slice(1)) { const d = +row[iD] / 1000, t = row[iT] ?? ''; if (URBAN.test(t)) urban += d; if (TRAFFIC.test(t)) traffic += d; }
      return { coords: f.geometry.coordinates, km: +f.properties['track-length'] / 1000, up: +f.properties['filtered ascend'], urban, traffic };
    }
    const txt = (await r.text()).slice(0, 160);
    if (k < 2 && /watchdog|busy|timeout|overload/i.test(txt)) { await sleep(1500); continue; }
    if (profile !== 'fastbike' && k < 3 && !/not mapped|no route/i.test(txt)) { profile = 'fastbike'; continue; }
    throw new Error(txt || `BRouter ${r.status}`);
  }
}

// ---------- Relieve (tiles Terrarium de AWS, gratis y sin clave) ----------
const DEM_Z = 10, tiles = new Map();
function tileXY([lon, lat]) {
  const n = 2 ** DEM_Z, la = rad(lat);
  return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * n];
}
function loadTile(x, y) {
  const k = `${x}/${y}`;
  if (!tiles.has(k)) tiles.set(k, (async () => {
    const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${DEM_Z}/${x}/${y}.png`);
    if (!r.ok) throw new Error('relieve');
    const img = await createImageBitmap(await r.blob());
    const cv = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, 256, 256).data, e = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
    return e;
  })().catch(err => { tiles.delete(k); throw err; }));
  return tiles.get(k);
}
export async function elevations(points) {
  const xy = points.map(tileXY), need = new Set(xy.map(([x, y]) => `${Math.floor(x)}/${Math.floor(y)}`));
  const got = new Map(await Promise.all([...need].map(async k => [k, await loadTile(...k.split('/').map(Number))])));
  return xy.map(([x, y]) => { const t = got.get(`${Math.floor(x)}/${Math.floor(y)}`);
    return t[Math.min(255, Math.floor((y % 1) * 256)) * 256 + Math.min(255, Math.floor((x % 1) * 256))]; });
}
// Lleva un punto a tierra firme (en la costa, los puntos de paso no pueden caer en el mar).
async function toLand(start, p) {
  for (let k = 0; k < 5; k++) {
    const q = k ? dest(start, bearing(start, p), hav(start, p) * (1 - 0.18 * k)) : p;
    try { if ((await elevations([q]))[0] > 2) return q; } catch { return p; }
  }
  return null;
}

// ---------- Tus carreteras (salidas de Strava) ----------
export function decodePolyline(s) {
  const out = []; let i = 0, lat = 0, lon = 0;
  const next = () => { let r = 0, sh = 0, b; do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < s.length) { lat += next(); lon += next(); out.push([lon / 1e5, lat / 1e5]); }
  return out;
}
const CELL = 0.0025;   // ~250 m
const cellOf = ([lon, lat]) => `${Math.round(lon / CELL)},${Math.round(lat / CELL)}`;
// Densifica una línea (los polilíneas de Strava traen puntos muy separados).
function densify(pts, stepKm = 0.1) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const n = Math.max(1, Math.ceil(hav(pts[i], pts[i + 1]) / stepKm));
    for (let k = 0; k < n; k++) out.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k / n, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k / n]);
  }
  if (pts.length) out.push(pts.at(-1));
  return out;
}
// Mapa de lo que has rodado cerca de la salida: celdas conocidas, puntos y salidas completas.
export function myRoads(tracks, start, radius) {
  const cells = new Set(), pts = [], rides = [];
  for (const t of tracks ?? []) {
    if (!t.poly) continue;
    const p = decodePolyline(t.poly);
    if (p.length < 2 || !p.some(q => hav(q, start) < radius)) continue;
    const d = densify(p);
    d.forEach(q => cells.add(cellOf(q)));
    for (let i = 0; i < d.length; i += 5) pts.push(d[i]);
    rides.push({ ...t, pts: p });
  }
  return { cells, pts, rides, known: q => cells.has(cellOf(q)) };
}
const nearestOn = (pts, q, maxKm) => { let best = null, bd = maxKm; for (const p of pts) { const d = hav(p, q); if (d < bd) { bd = d; best = p; } } return best; };

// Puntos por donde sales de la ciudad en tus salidas: dónde está cada salida a ~7 km del inicio.
function exitPoints(roads, start, km) {
  const r = Math.min(8, Math.max(4, km * 0.12)), out = [];
  for (const t of roads.rides) {
    if (hav(t.pts[0], start) > 2.5) continue;
    const d = densify(t.pts);
    const a = d.find(q => hav(q, start) >= r), b = [...d].reverse().find(q => hav(q, start) >= r);
    if (a) out.push(a); if (b) out.push(b);
  }
  return out;
}

// ---------- Candidatas ----------
// Vuelta por puntos de paso. Cada punto se ajusta: a tus carreteras si las hay cerca; si no, a tierra firme.
async function viaRoute(start, wps, roads) {
  const fixed = [];
  for (const w of wps) {
    const s = roads.pts.length ? nearestOn(roads.pts, w, 2.5) : null;
    const p = s ?? await toLand(start, w);
    if (p) fixed.push(p.map(v => +v.toFixed(5)));
  }
  if (!fixed.length) throw new Error('Puntos de paso en el mar');
  return brouter([start, ...fixed, start]);
}
// Vuelta circular en una dirección, empezando por tu salida habitual de la ciudad hacia ese lado (si la hay).
function loopWps(start, km, b, exits) {
  const r = km / (2 * Math.PI) / 1.3, c = dest(start, b, r);
  const wps = [1, 2, 3].map(k => dest(c, b + 180 + k * 90, r));
  const ex = exits.filter(e => angDiff(bearing(start, e), b) < 60).sort((x, y) => angDiff(bearing(start, x), b) - angDiff(bearing(start, y), b))[0];
  return ex ? [ex, ...wps] : wps;
}
function viaWps(start, P, km) {
  const d = hav(start, P), b = bearing(start, P), mid = dest(start, b, d / 2);
  const h = Math.sqrt(Math.max(0, (km / 1.3 / 4) ** 2 - (d / 2) ** 2)) || 0.5;
  return [dest(mid, b + 90, h), P, dest(mid, b - 90, h)];
}

// Puertos de montaña de OpenStreetMap (nodos de carretera con mountain_pass=yes).
async function osmPasses(start, radius) {
  const q = `[out:json][timeout:10];node["mountain_pass"="yes"](around:${Math.round(radius * 1000)},${start[1]},${start[0]});out;`;
  const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout?.(9000) });
  if (!r.ok) throw new Error('overpass');
  return (await r.json()).elements.map(n => ({ pos: [+n.lon.toFixed(5), +n.lat.toFixed(5)], name: n.tags?.name ?? null, pass: true }));
}

// Añade altitud del relieve a una línea sin ella (salidas de Strava).
async function withElevation(pts) {
  const d = densify(pts, 0.08), e = await elevations(d);
  return d.map((p, i) => [p[0], p[1], Math.round(e[i])]);
}
const routeKm = c => c.reduce((s, p, i) => i ? s + hav(c[i - 1], p) : 0, 0);
const routeUp = c => { let u = 0; for (let i = 1; i < c.length; i++) u += Math.max(0, c[i][2] - c[i - 1][2]); return u; };

// Fracción de la ruta que repite carretera en sentido contrario (idas y vueltas por el mismo sitio).
function overlap(coords) {
  const seen = new Map(), step = Math.max(1, Math.floor(coords.length / 600)); let rep = 0, n = 0;
  for (let i = 0; i < coords.length; i += step) {
    const k = cellOf(coords[i]); n++;
    if (seen.has(k) && i - seen.get(k) > 30 * step) rep++; else if (!seen.has(k)) seen.set(k, i);
  }
  return n ? rep / n : 0;
}

// Analiza una ruta: subidas, llano, familiaridad, ciudad, tráfico y nota final.
function evaluate(r, ctx) {
  const { pref, need, km, roads } = ctx;
  const climbs = detectClimbs(r.coords);
  const best = climbs.map(c => ({ c, t: climbMinutes(c, need.watts, need.kg) })).sort((a, b) => b.t - a.t)[0];
  const flats = pref === 'flat' ? detectFlats(r.coords) : [];
  const needKm = need.min / 60 * speedAt(need.watts, 0, need.kg);
  const step = Math.max(1, Math.floor(r.coords.length / 400));
  let fam = 0, n = 0; for (let i = 0; i < r.coords.length; i += step) { n++; if (roads.known(r.coords[i])) fam++; }
  const o = { ...r, climbs, climb: pref === 'climb' ? best?.c ?? null : null, climbMin: best ? Math.round(best.t) : 0,
    flat: flats[0] ?? null, needKm, fam: roads.cells.size ? fam / n : 0, ovl: overlap(r.coords) };
  const urbanF = (o.urban ?? 0) / o.km, trafficF = (o.traffic ?? 0) / o.km;
  const terrain = pref === 'climb' ? (o.climb ? Math.min(o.climbMin / Math.max(need.min, 5), 2) * 4 : 0)
    : pref === 'flat' ? Math.min((o.flat?.km ?? 0) / Math.max(needKm, 2), 2) * 4 : 0;
  o.score = terrain + 4 * o.fam - 10 * urbanF - 10 * trafficF - 8 * o.ovl - 4 * Math.abs(o.km - km) / km;
  o.fits = pref === 'climb' ? o.climbMin >= need.min * 0.8 : pref === 'flat' ? (o.flat?.km ?? 0) >= needKm * 0.8 : true;
  return o;
}

// ---------- Planificador ----------
// tracks: salidas de Strava ({ name, km, poly }). onStep(texto) informa del progreso.
export async function planRoutes(start, km, pref, need, tracks, onStep = () => {}) {
  const radius = Math.min(35, km * 0.45);
  const roads = myRoads(tracks, start, radius);
  const ctx = { pref, need, km, roads };
  const out = [];

  // 1. Tus salidas que salen de aquí y encajan en distancia y terreno.
  const mine = roads.rides.filter(t => hav(t.pts[0], start) < 3 && hav(t.pts.at(-1), start) < 5 && t.km > km * 0.75 && t.km < km * 1.3).slice(0, 25);
  if (mine.length) onStep('Revisando tus salidas de Strava…');
  for (const t of mine) {
    try {
      const coords = await withElevation(t.pts);
      out.push(evaluate({ coords, km: t.km || routeKm(coords), up: t.elev ?? routeUp(coords), own: t.name || 'Salida de Strava', urban: 0, traffic: 0 }, { ...ctx, roads: { known: () => true, cells: roads.cells } }));
    } catch {}
  }
  const ownOk = out.filter(r => r.fits).sort((a, b) => b.score - a.score).slice(0, 2);

  // 2. Rutas nuevas (máx. 6 peticiones, de una en una).
  const exits = exitPoints(roads, start, km), jobs = [];
  if (pref === 'climb') {
    const passes = await osmPasses(start, radius).catch(() => []);
    // Cimas de las subidas de tus salidas: son puertos con carretera, y los conoces.
    const myTops = [];
    for (const t of roads.rides.slice(0, 40)) {
      try { const c = await withElevation(t.pts);
        for (const cl of detectClimbs(c)) if (climbMinutes(cl, need.watts, need.kg) >= need.min) myTops.push({ pos: c[Math.min(c.length - 1, cl.to)].slice(0, 2), name: null, mine: true, t: climbMinutes(cl, need.watts, need.kg) });
      } catch {}
    }
    const cands = [];
    for (const c of [...myTops.sort((a, b) => a.t - b.t), ...passes]) {
      const d = hav(start, c.pos);
      if (d < 2 || d > km / 1.3 / 2 || cands.some(o => hav(o.pos, c.pos) < 3)) continue;
      cands.push(c); if (cands.length >= 4) break;
    }
    for (const c of cands) jobs.push(async () => {
      const r = await viaRoute(start, viaWps(start, c.pos, km), roads);
      const both = [r, reverse(r)].map(x => evaluate({ ...x, via: c }, ctx)).sort((a, b) => b.score - a.score);
      return both[0];
    });
  }
  // Vueltas en distintas direcciones; para series en llano, primero las direcciones con menos relieve.
  let bearings = [0, 60, 120, 180, 240, 300].map(b => (b + Math.floor(Math.random() * 60)) % 360);
  if (pref !== 'any') try {
    const r0 = km / (2 * Math.PI) / 1.3;
    const rings = bearings.map(b => { const c = dest(start, b, r0); return Array.from({ length: 18 }, (_, k) => dest(c, k * 20, r0)); });
    const e = await elevations(rings.flat());
    const rough = rings.map((ring, i) => ring.reduce((s, _, k) => s + Math.abs(e[i * 18 + k] - e[i * 18 + (k + 1) % 18]), 0));
    bearings = bearings.map((b, i) => [b, rough[i]]).sort((a, b) => pref === 'flat' ? a[1] - b[1] : b[1] - a[1]).map(x => x[0]);
  } catch {}
  // Si tienes salidas, se prioriza ir hacia donde sueles ir.
  if (exits.length) bearings.sort((a, b) => Math.min(...exits.map(e => angDiff(bearing(start, e), a))) - Math.min(...exits.map(e => angDiff(bearing(start, e), b))));
  for (const b of bearings) jobs.push(async () => evaluate(await viaRoute(start, loopWps(start, km, b, exits), roads), ctx));

  const fresh = [], budget = pref === 'climb' ? 6 : 5;
  for (const [i, job] of jobs.slice(0, budget).entries()) {
    onStep(`Calculando ruta ${i + 1} de ${Math.min(budget, jobs.length)}…`);
    try { fresh.push(await job()); } catch {}
    if (fresh.filter(r => r.fits && r.score > 0).length >= 4) break;
  }
  if (!ownOk.length && !fresh.length) throw new Error('No se pudo calcular ninguna ruta. Comprueba la conexión o prueba otro punto de salida.');
  // Descarta las nuevas que son claramente malas (mucha ciudad, tráfico o ida y vuelta) si hay alternativas.
  const good = fresh.filter(r => r.urban / r.km < 0.35 && r.traffic / r.km < 0.25 && r.ovl < 0.35);
  const pool = (good.length >= 2 ? good : fresh).sort((a, b) => (b.fits - a.fits) || b.score - a.score);
  // Tus salidas van primero, salvo que una ruta nueva sea claramente mejor.
  const ownBest = ownOk.length ? Math.max(...ownOk.map(o => o.score)) : -Infinity;
  const better = pool.filter(r => r.score > ownBest + 2);
  return [...better, ...ownOk, ...pool.filter(r => !better.includes(r))].slice(0, 4);
}
