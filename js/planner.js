// Planificador de rutas: genera candidatas con BRouter, las puntúa (terreno, tráfico, ciudad, ida y vuelta,
// carreteras que ya usas) y propone primero tus propias salidas de Strava cuando encajan con la sesión.
import { hav, detectClimbs, detectFlats, speedAt, climbMinutes, reverse } from './climbs.js';
import { WORKOUTS, buildSession } from './workouts.js';
import { CITIES } from './cities.js';
import { urbanArea } from './urban.js';
import { placeSession, sessionSpec } from './session.js';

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
  // Series a ritmo sostenido (también los fondos con tempo o sweet spot): mejor en llano.
  return ['thr', 'hi', 'test', 'tempo'].includes(w.kind) ? 'flat' : 'any';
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
  return { min: Math.round(best.min), watts: Math.round(ftp * (best.pct || 70) / 100), kg, n, spec: sessionSpec(session, profile) };
}

// ---------- BRouter (servidor público: una petición cada vez, o corta las que se solapan) ----------
export const log = [], debug = {};
let queue = Promise.resolve();
const legCache = new Map();
// Servicio de rutas: OpenRouteService si hay clave (más fiable); si falla o no hay clave, BRouter.
let orsKey = null;
export const setOrsKey = k => { orsKey = k || null; };
function route(points) {
  const run = async () => {
    if (orsKey) try { return await orsNow(points); } catch (e) { log.push('ORS: ' + e.message); if (/clave/.test(e.message)) throw e; }
    return brouterWhole(points);
  };
  const p = queue.then(run, run); queue = p.catch(() => {}); return p;
}
async function brouterWhole(points) {
  try { return await brouterNow(points, 'fastbike-lowtraffic'); }
  catch (e) { if (/watchdog|retry later/i.test(e.message)) return brouterLegs(points); throw e; }
}
// OpenRouteService, perfil de bici de carretera. Tipos de vía: 1 carretera principal, 3 calle, 4 camino, 6 carril bici, 7 acera.
async function orsNow(points) {
  for (let k = 0; ; k++) {
    const r = await fetch('https://api.heigit.org/openrouteservice/v2/directions/cycling-road/geojson', {
      method: 'POST', headers: { Authorization: orsKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ coordinates: points, elevation: true, extra_info: ['waytype'], radiuses: points.map(() => 3000), options: { avoid_features: ['steps', 'ferries'] } }) });
    if (r.status === 401 || r.status === 403) throw new Error('La clave de OpenRouteService no es válida.');
    if (r.status === 429 && k < 2) { await sleep(3000); continue; }
    if (!r.ok) throw new Error(((await r.json().catch(() => null))?.error?.message ?? `ORS ${r.status}`).slice(0, 120));
    const f = (await r.json()).features[0], c = f.geometry.coordinates, segs = [];
    for (const [a, b, v] of f.properties.extras?.waytype?.values ?? [])
      for (let i = a; i < b; i++) segs.push([c[i + 1][0], c[i + 1][1], hav(c[i], c[i + 1]), [3, 4, 6, 7].includes(v), v === 1]);
    return { coords: c, km: f.properties.summary.distance / 1000, up: f.properties.ascent ?? f.properties.summary.ascent ?? 0, segs };
  }
}
// BRouter tramo a tramo (cálculos cortos, que el servidor corta menos) cuando la ruta entera no sale.
async function brouterLegs(points, profile = 'fastbike-lowtraffic') {
  const out = { coords: [], km: 0, up: 0, segs: [] };
  for (let i = 0; i < points.length - 1; i++) {
    if (hav(points[i], points[i + 1]) < 0.05) continue;
    const key = `${points[i]}|${points[i + 1]}|${profile}`;
    if (!legCache.has(key)) { const p = brouterNow([points[i], points[i + 1]], profile); legCache.set(key, p); p.catch(() => legCache.delete(key)); }
    const leg = await legCache.get(key);
    out.coords.push(...(out.coords.length ? leg.coords.slice(1) : leg.coords));
    out.km += leg.km; out.up += leg.up; out.segs.push(...leg.segs);
  }
  if (!out.coords.length) throw new Error('Ruta vacía');
  return out;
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
      const segs = m.slice(1).map(row => { const t = row[iT] ?? ''; return [+row[0] / 1e6, +row[1] / 1e6, +row[iD] / 1000, URBAN.test(t), TRAFFIC.test(t)]; });
      return { coords: f.geometry.coordinates, km: +f.properties['track-length'] / 1000, up: +f.properties['filtered ascend'], segs };
    }
    const txt = (await r.text()).slice(0, 160);
    log.push(`${r.status} ${profile}: ${txt.slice(0, 80)}`);
    if (k < 2 && /watchdog|busy|timeout|overload/i.test(txt)) { await sleep(1000 + 1000 * k); continue; }
    if (/retry later/i.test(txt)) throw new Error('El servidor de rutas gratuito está saturado: prueba en unos minutos.');
    if (profile !== 'fastbike' && k < 5 && !/not mapped|no route/i.test(txt)) { profile = 'fastbike'; continue; }
    throw new Error(txt || `BRouter ${r.status}`);
  }
}

// ---------- Relieve (tiles Terrarium de AWS, gratis y sin clave) ----------
const tiles = new Map();
function tileXY([lon, lat], z) {
  const n = 2 ** z, la = rad(lat);
  return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * n];
}
function loadTile(z, x, y) {
  const k = `${z}/${x}/${y}`;
  if (!tiles.has(k)) tiles.set(k, (async () => {
    const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`);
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
export async function elevations(points, z = 10) {
  const xy = points.map(p => tileXY(p, z)), need = new Set(xy.map(([x, y]) => `${Math.floor(x)}/${Math.floor(y)}`));
  const got = new Map(await Promise.all([...need].map(async k => [k, await loadTile(z, ...k.split('/').map(Number))])));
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
async function viaRoute(start, wps, roads, cities = { has: () => false }) {
  const fixed = [];
  for (const w0 of wps) {
    const w = w0.keep ? w0 : outOfCity(cities, start, w0); if (!w) continue;
    const s = roads.pts.length ? nearestOn(roads.pts, w, 2.5) : null;
    const p = s ?? await toLand(start, w);
    if (p) fixed.push(p.map(v => +v.toFixed(5)));
  }
  if (!fixed.length) throw new Error('Puntos de paso en el mar');
  return route([start, ...fixed, start]);
}
// Vuelta en una dirección. Si sales desde una ciudad, primero un tramo de salida (por donde sales en tus salidas
// si las hay; si no, la salida más corta de la zona urbana) y la vuelta se dibuja ya fuera.
function stemFor(start, b, cities, exits) {
  const e = escapeKm(cities, start, b);
  const ex = exits.filter(p => angDiff(bearing(start, p), b) < 50).sort((x, y) => angDiff(bearing(start, x), b) - angDiff(bearing(start, y), b))[0];
  if (ex) return { e: Math.max(e, hav(start, ex)), pt: Object.assign([...ex], { keep: true }) };
  return e > 0.5 ? { e, pt: dest(start, b, e + 1) } : { e: 0, pt: null };
}
function loopWps(start, km, b, cities, exits, scale = 1) {
  const st = stemFor(start, b, cities, exits);
  const L = km - 2 * st.e * 1.3;
  if (L < km * 0.35) return null;
  const r = L / (2 * Math.PI) / 1.3 * scale, c = dest(st.pt ?? start, b, r);
  const ring = [1, 2, 3].map(k => dest(c, b + 180 + k * 90, r));
  return st.pt ? [st.pt, ...ring, st.pt] : ring;
}
function viaWps(start, P, km, cities, exits) {
  const b = bearing(start, P), st = stemFor(start, b, cities, exits), from = st.pt ?? start;
  const d = hav(from, P), mid = dest(from, b, d / 2), L = km - 2 * st.e * 1.2;
  const h = Math.sqrt(Math.max(0, (L / 1.3 / 4) ** 2 - (d / 2) ** 2)) || 0.5;
  const core = [dest(mid, b + 90, h), Object.assign([...P], { keep: true }), dest(mid, b - 90, h)];
  return st.pt ? [st.pt, ...core, st.pt] : core;
}

// Zona urbana aproximada: un círculo por núcleo (radio según habitantes). Solo de respaldo, sin conexión a los mapas.
function circlesNear(start, radius) {
  const cs = CITIES.filter(([lon, lat]) => hav([lon, lat], start) < radius + 20)
    .map(([lon, lat, k]) => ({ pos: [lon, lat], r: Math.max(0.5, 0.5 * Math.sqrt(k / 10)) }));
  return p => cs.some(c => hav(c.pos, p) < c.r);
}
// Zona urbana real (densidad de calles de OpenStreetMap) hasta 20 km de la salida; más lejos, los círculos.
export async function citiesNear(start, radius, onStep = () => {}) {
  const circles = circlesNear(start, radius);
  try {
    const u = await urbanArea(start, Math.min(20, radius + 5), (i, n) => { if (n > 4 && i % 6 === 0) onStep(`Cargando el mapa urbano (${i} de ${n})…`); });
    return { has: p => u.has(p) ?? circles(p), real: true };
  } catch (e) { log.push('urbano: ' + e.message); return { has: circles, real: false }; }
}
// Puertos de montaña de OpenStreetMap (nodos de carretera con mountain_pass=yes).
async function osmPasses(start, radius) {
  const q = `[out:json][timeout:8];node["mountain_pass"="yes"](around:${Math.round(radius * 1000)},${start[1]},${start[0]});out;`;
  const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout?.(8000) });
  if (!r.ok) throw new Error('overpass');
  return (await r.json()).elements.map(n => ({ pos: [+n.lon.toFixed(5), +n.lat.toFixed(5)], name: n.tags?.name ?? null, pass: true }));
}
const inCity = (cities, p) => cities.has(p);
// Km hasta salir de la zona urbana yendo en una dirección.
function escapeKm(cities, start, b) {
  for (let d = 0; d <= 25; d += 0.5) if (!inCity(cities, dest(start, b, d))) return d;
  return 25;
}
// Saca un punto de paso de la ciudad empujándolo hacia fuera (máx. 6 km).
function outOfCity(cities, start, p) {
  if (!inCity(cities, p)) return p;
  const b = bearing(start, p), d0 = hav(start, p);
  for (let d = d0 + 0.5; d <= d0 + 6; d += 0.5) { const q = dest(start, b, d); if (!inCity(cities, q)) return q; }
  return null;
}

// Añade altitud del relieve a una línea sin ella (salidas de Strava).
async function withElevation(pts) {
  const d = densify(pts, 0.08), e = await elevations(d, 11);
  return d.map((p, i) => [p[0], p[1], Math.round(e[i])]);
}
const routeKm = c => c.reduce((s, p, i) => i ? s + hav(c[i - 1], p) : 0, 0);
const routeUp = c => { let u = 0; for (let i = 1; i < c.length; i++) u += Math.max(0, c[i][2] - c[i - 1][2]); return u; };
// Desnivel positivo con la altitud suavizada (media de 5 puntos) para no sumar ruido.
function smoothUp(c) {
  if (!c.some(p => p[2] != null)) return 0;
  const e = c.map((_, i) => { const w = c.slice(Math.max(0, i - 2), i + 3).map(p => p[2] ?? 0); return w.reduce((a, b) => a + b, 0) / w.length; });
  let u = 0; for (let i = 1; i < e.length; i++) u += Math.max(0, e[i] - e[i - 1]); return Math.round(u);
}

// Fracción de la ruta que repite carretera en sentido contrario (idas y vueltas por el mismo sitio).
function overlap(coords, skip = () => false) {
  const seen = new Map(), step = Math.max(1, Math.floor(coords.length / 600)); let rep = 0, n = 0;
  for (let i = 0; i < coords.length; i += step) {
    if (skip(coords[i])) continue;
    const k = cellOf(coords[i]); n++;
    if (seen.has(k) && i - seen.get(k) > 30 * step) rep++; else if (!seen.has(k)) seen.set(k, i);
  }
  return n ? rep / n : 0;
}

// Analiza una ruta: subidas, llano, familiaridad, ciudad, tráfico y nota final.
function evaluate(r, ctx) {
  const { pref, need, km, roads, cities } = ctx;
  const sm = { smooth: r.dem ? 5 : 2 };
  const climbs = detectClimbs(r.coords, sm);
  const best = climbs.map(c => ({ c, t: climbMinutes(c, need.watts, need.kg) })).sort((a, b) => b.t - a.t)[0];
  // Solo cuentan los llanos fuera de la ciudad (sin semáforos ni cruces cada pocos metros).
  // Con algo más de suavizado y tolerancia (el relieve de los servicios de rutas tiene ruido: puentes, pasos elevados)
  // y uniendo llanos separados por cortes de menos de 600 m.
  const flats = pref === 'flat' ? mergeFlats(detectFlats(r.coords, { smooth: r.dem ? 5 : 4, maxGrade: 2.5, minKm: 1 })
    .flatMap(f => outsideCity(f, r.coords, cities))).filter(f => f.km >= 2) : [];
  const needKm = need.min / 60 * speedAt(need.watts, 0, need.kg);
  const step = Math.max(1, Math.floor(r.coords.length / 400));
  let fam = 0, n = 0; for (let i = 0; i < r.coords.length; i += step) { n++; if (roads.known(r.coords[i])) fam++; }
  let cityKm = 0, urban = 0, traffic = 0;
  for (const [lon, lat, d, u, t] of r.segs ?? []) { if (inCity(cities, [lon, lat])) cityKm += d; else if (u) urban += d; if (t) traffic += d; }
  const o = { ...r, up: r.up > 0 ? r.up : smoothUp(r.coords), climbs, climb: pref === 'climb' ? best?.c ?? null : null, climbMin: best ? Math.round(best.t) : 0,
    flat: flats[0] ?? null, needKm, fam: roads.cells.size ? fam / n : 0, ovl: overlap(r.coords, p => inCity(cities, p)), cityKm, urban, traffic };
  // Km de ciudad que se pueden evitar: los que superan la salida más corta (ida y vuelta).
  const extraCity = Math.max(0, cityKm - ctx.minCity) / o.km;
  // La sesión entera sobre la ruta: dónde caen las series y cuánto trabajo cae en el terreno bueno.
  if (need.spec) try { o.plan = placeSession(r.coords, need.spec, p => inCity(cities, p), o.climb); } catch { o.plan = null; }
  const fitS = o.plan?.fit ?? null;
  const maxUp = need.spec?.maxUp ?? (pref === 'flat' ? 10 : 99);
  const upPen = Math.max(0, o.up / o.km - maxUp) / maxUp * 6;
  const terrain = pref === 'climb' ? (o.climb ? Math.min(o.climbMin / Math.max(need.min, 5), 2) * 4 : 0)
    : pref === 'flat' ? (fitS != null ? fitS * 8 : Math.min((o.flat?.km ?? 0) / Math.max(needKm, 2), 2) * 4) - Math.min(4, o.up / o.km / 5) : 0;
  o.score = terrain - upPen + 4 * o.fam - 12 * extraCity - 4 * urban / o.km - 12 * traffic / o.km - 8 * o.ovl - 4 * Math.abs(o.km - km) / km;
  o.bad = extraCity > 0.25 || traffic / o.km > 0.2 || o.ovl > 0.35 || o.km > km * 1.25 || o.km < km * 0.8 || o.up / o.km > maxUp;
  o.fits = pref === 'climb' ? o.climbMin >= need.min * 0.8 : pref === 'flat' ? (fitS != null ? fitS >= 0.75 : (o.flat?.km ?? 0) >= Math.min(needKm * 0.6, 6)) : true;
  o.maxUp = maxUp;
  return o;
}

// Parte un tramo llano en sus trozos fuera de la ciudad.
function outsideCity(f, coords, cities) {
  const out = []; let km = f.startKm, run = null;
  for (let i = f.from; i < Math.min(f.to, coords.length - 1); i++) {
    const out_ = !inCity(cities, coords[i]);
    if (out_ && !run) run = { startKm: km, from: i, up: 0 };
    if (!out_ && run) { out.push({ ...run, endKm: km, km: +(km - run.startKm).toFixed(2), to: i }); run = null; }
    km += hav(coords[i], coords[i + 1]);
  }
  if (run) out.push({ ...run, endKm: km, km: +(km - run.startKm).toFixed(2), to: f.to });
  return out;
}
// Une tramos llanos consecutivos separados por cortes cortos (cruces, puentes).
function mergeFlats(list) {
  const s = [...list].sort((a, b) => a.startKm - b.startKm), out = [];
  for (const f of s) {
    const l = out.at(-1);
    if (l && f.startKm - l.endKm < 0.6) Object.assign(l, { endKm: f.endKm, km: +(f.endKm - l.startKm).toFixed(2), to: f.to, up: l.up + f.up });
    else out.push({ ...f });
  }
  return out.sort((a, b) => b.km - a.km);
}

// Tramos llanos candidatos según el modelo de relieve: rectas de unos needKm km, en tierra,
// fuera de la ciudad y con muy poco desnivel, a una distancia que permita ir y volver con los km pedidos.
// Si no hay rectas tan largas (llanos entre pueblos, como el Delta del Llobregat), se prueba con más cortas.
async function flatTargets(start, km, needKm, cities) {
  const L0 = Math.max(4, Math.min(12, needKm));
  for (const L of [...new Set([L0, Math.min(L0, 8), 5])]) {
    const t = await flatTargetsL(start, km, L, cities);
    if (t.length) return t;
  }
  return [];
}
async function flatTargetsL(start, km, L, cities) {
  const maxD = Math.max(5, (km * 1.5 - L) / 2.5), cands = [];
  for (let b = 0; b < 360; b += 20) {
    const minD = escapeKm(cities, start, b) + L / 2;
    for (let d = Math.max(3, minD); d <= maxD; d += 2) {
      const mid = dest(start, b, d);
      if (inCity(cities, mid)) continue;
      for (let th = 0; th < 180; th += 30) {
        const pts = [-3, -2, -1, 0, 1, 2, 3].map(k => dest(mid, th, k * L / 6));
        if (pts.some(p => inCity(cities, p))) continue;
        cands.push({ b, d, th, mid, pts });
      }
    }
  }
  if (!cands.length) return [];
  const e = await elevations(cands.flatMap(c => c.pts), 11);
  const ok = [];
  cands.forEach((c, i) => {
    const h = e.slice(i * 7, i * 7 + 7);
    if (h.some(x => x < 1)) return;                                   // mar
    const step = Math.max(...h.slice(1).map((x, k) => Math.abs(x - h[k])));
    const range = Math.max(...h) - Math.min(...h);
    if (step > L / 6 * 1000 * 0.015 || range > 30) return;
    ok.push({ ...c, range, score: range + c.d * 1.5, a: c.pts[0], b: c.pts[6] });
  });
  ok.sort((x, y) => x.score - y.score);
  const picked = [];
  for (const c of ok) { if (!picked.some(p => hav(p.mid, c.mid) < 4)) picked.push(c); if (picked.length >= 4) break; }
  return picked.map(({ mid, a, b, range, d }) => ({ mid, a, b, range, d, L }));
}

// ---------- Planificador ----------
// tracks: salidas de Strava ({ name, km, elev, poly }). onStep(texto) informa del progreso.
// Si la salida cae en un sitio sin calles para bici (vías del tren, un parque cerrado…), la calle buena más cercana.
async function nearbyStart(start) {
  for (const d of [0.15, 0.3, 0.6]) for (let b = 0; b < 360; b += 45) {
    const p = dest(start, b, d);
    try { await route([p, dest(p, b, 1), p]); return p; } catch (e) { if (!/island|no track|routable point/i.test(e.message)) return null; }
  }
  return null;
}

export async function planRoutes(start, km, pref, need, tracks, onStep = () => {}, stream = null, moved = false) {
  log.length = 0;
  const radius = Math.min(35, km * 0.45);
  const roads = myRoads(tracks, start, radius);
  const cities = await citiesNear(start, radius, onStep);
  const bearings0 = Array.from({ length: 12 }, (_, i) => i * 30);
  const esc = bearings0.map(b => escapeKm(cities, start, b));
  const ctx = { pref, need, km, roads, cities, minCity: 2.4 * Math.min(...esc) };
  const out = [];

  // 1. Tus salidas que salen de aquí y encajan en distancia y terreno.
  const mine = roads.rides.filter(t => hav(t.pts[0], start) < 3 && hav(t.pts.at(-1), start) < 5 && t.km > km * 0.8 && t.km < km * 1.25).slice(0, 25);
  if (mine.length) onStep('Revisando tus salidas de Strava…');
  // Primero con el relieve aproximado; a las que encajan se les pide a Strava el recorrido y la altitud reales.
  for (const t of mine) {
    try {
      const coords = await withElevation(t.pts);
      out.push(evaluate({ coords, km: t.km || routeKm(coords), up: t.elev ?? routeUp(coords), own: t.name || 'Salida de Strava', dem: true, sid: t.id }, { ...ctx, roads: { known: () => true, cells: roads.cells } }));
    } catch {}
  }
  out.sort((a, b) => (b.fits - a.fits) || b.score - a.score);
  if (stream) for (const [i, o] of out.slice(0, 3).entries()) {
    try { const c = await stream(o.sid); if (c?.length > 10)
      out[i] = evaluate({ coords: c, km: o.km, up: o.up, own: o.own, sid: o.sid }, { ...ctx, roads: { known: () => true, cells: roads.cells } }); } catch {}
  }
  const ownOk = out.filter(r => r.fits && r.up / r.km <= r.maxUp * 1.15).sort((a, b) => b.score - a.score).slice(0, 2);

  // 2. Rutas nuevas (de una en una: el servidor gratuito no admite varias a la vez).
  const exits = exitPoints(roads, start, km), jobs = [];
  if (pref === 'flat') {
    onStep('Buscando tramos llanos fuera de la ciudad…');
    // Todo el bloque de series (con sus recuperaciones) debería ir seguido en llano.
    const needKm = need.spec?.workMin ? need.spec.workMin / 60 * speedAt(need.watts, 0, need.kg) * 0.85 : need.min / 60 * speedAt(need.watts, 0, need.kg);
    const targets = await flatTargets(start, km, needKm, cities).catch(e => { log.push('llanos: ' + e.message); return []; });
    debug.flatTargets = targets;
    for (const t of targets) jobs.push(async () => {
      const b = bearing(start, t.mid), st = stemFor(start, b, cities, exits);
      const [A, B] = hav(st.pt ?? start, t.a) <= hav(st.pt ?? start, t.b) ? [t.a, t.b] : [t.b, t.a];
      const k = p => Object.assign([...p], { keep: true });
      const r = await viaRoute(start, [...(st.pt ? [st.pt] : []), k(A), k(t.mid), k(B), ...(st.pt ? [st.pt] : [])], roads, cities);
      // Salir hacia el llano obliga a cruzar ciudad en esa dirección: no se penaliza más de lo inevitable.
      return evaluate({ ...r, flatTarget: t }, { ...ctx, minCity: Math.max(ctx.minCity, 2.4 * escapeKm(cities, start, b)) });
    });
  }
  if (pref === 'climb') {
    onStep('Buscando puertos cercanos…');
    const passes = await osmPasses(start, radius).catch(() => []);
    // Cimas de las subidas de tus salidas (puertos con carretera que conoces) y puertos de OpenStreetMap.
    const myTops = [];
    for (const t of roads.rides.slice(0, 40)) {
      try { const c = await withElevation(t.pts);
        for (const cl of detectClimbs(c, { smooth: 5 })) { const tm = climbMinutes(cl, need.watts, need.kg);
          if (tm >= need.min) myTops.push({ pos: c[Math.min(c.length - 1, cl.to)].slice(0, 2), name: null, mine: true, t: tm }); }
      } catch {}
    }
    const cands = [];
    for (const c of [...myTops.sort((a, b) => a.t - b.t), ...passes]) {
      const d = hav(start, c.pos);
      if (d < 2 || d > km / 1.3 / 2 || inCity(cities, c.pos) || cands.some(o => hav(o.pos, c.pos) < 3)) continue;
      cands.push(c); if (cands.length >= 4) break;
    }
    for (const c of cands) jobs.push(async () => {
      const r = await viaRoute(start, viaWps(start, c.pos, km, cities, exits), roads, cities);
      return [r, reverse(r)].map(x => evaluate({ ...x, via: c }, ctx)).sort((a, b) => b.score - a.score)[0];
    });
  }
  // Vueltas: primero las direcciones por las que se sale antes de la ciudad (y, si tienes salidas, hacia donde sueles ir).
  let order = bearings0.map((b, i) => ({ b: (b + Math.floor(Math.random() * 20)) % 360, e: esc[i], rough: 0 }));
  if (pref !== 'any') try {
    const rings = order.map(o => { const st = stemFor(start, o.b, cities, exits), r0 = Math.max(3, (km - 2 * st.e * 1.2) / (2 * Math.PI) / 1.3), c = dest(st.pt ?? start, o.b, r0);
      return Array.from({ length: 12 }, (_, k) => dest(c, k * 30, r0)); });
    const e = await elevations(rings.flat());
    order.forEach((o, i) => { o.rough = rings[i].reduce((s, _, k) => s + Math.abs(e[i * 12 + k] - e[i * 12 + (k + 1) % 12]), 0); if (rings[i].filter((_, k) => e[i * 12 + k] <= 2).length > 3) o.e += 50; });
  } catch {}
  const fam = b => exits.length ? Math.min(...exits.map(p => angDiff(bearing(start, p), b))) / 30 : 0;
  const key = o => o.e + fam(o.b) + (pref === 'flat' ? o.rough / 400 : pref === 'climb' ? -o.rough / 400 : 0);
  order.sort((a, b) => key(a) - key(b));
  // Direcciones variadas: no dos casi iguales.
  const picked = [];
  for (const o of order) if (!picked.some(p => angDiff(p.b, o.b) < 50)) picked.push(o);
  // La escala del círculo se corrige con lo que miden las rutas ya calculadas (las carreteras dan más vueltas que la línea recta).
  let scale = 1;
  for (const o of picked) jobs.push(async () => { const w = loopWps(start, km, o.b, cities, exits, scale); if (!w) throw new Error('lejos');
    const r = evaluate(await viaRoute(start, w, roads, cities), ctx);
    scale = Math.max(0.5, Math.min(1.4, scale * Math.sqrt(km / r.km)));
    return r; });

  const fresh = [], budget = 6, t0 = Date.now();
  for (const [i, job] of jobs.entries()) {
    if (i >= budget + 3 || Date.now() - t0 > 26000) break;
    onStep(`Calculando ruta ${fresh.length + 1}…`);
    try { const r = await job(); fresh.push(r); } catch (e) { log.push('job: ' + e.message); }
    if (fresh.filter(r => !r.bad && r.fits).length >= 3 || fresh.length >= budget) break;
  }
  if (!ownOk.length && !fresh.length && !moved && log.some(l => /island|no track|routable point/i.test(l))) {
    onStep('El punto de salida no tiene calles para bici: busco la más cercana…');
    const s2 = await nearbyStart(start);
    if (s2) return planRoutes(s2, km, pref, need, tracks, onStep, stream, true);
  }
  if (!ownOk.length && !fresh.length) throw new Error('No se pudo calcular ninguna ruta. Comprueba la conexión o prueba otro punto de salida.');
  // Salir de la ciudad cuanto antes: solo valen las rutas que no pasan por ciudad mucho más que la que menos pasa
  // (desde el centro de una ciudad grande, algo de ciudad es inevitable; lo que sobra, no).
  const okKm = r => r.km >= km * 0.8 && r.km <= km * 1.25;
  // Km con los que sí saldría: los de la sesión más la ida y vuelta inevitable por ciudad.
  const more = () => Math.round(Math.max(km * 1.3, km + ctx.minCity) / 5) * 5;
  const fail = m => Object.assign(new Error(m), { suggestKm: more() });
  const upOk = (r, f = 1) => r.up / r.km <= r.maxUp * f;
  const fitOf = r => r.plan?.fit ?? 0;
  const leastCity = Math.min(Infinity, ...fresh.filter(okKm).map(r => r.cityKm));
  const cityOk = r => r.cityKm <= Math.max(ctx.minCity, leastCity) + 0.25 * r.km;
  // Sesiones con series: solo se proponen rutas que cumplen el objetivo (mejor 2 buenas que 4 malas).
  debug.fresh = fresh; debug.jobs = jobs.length;
  // Los km pueden subir o bajar bastante si así se llega a un buen llano o puerto.
  if (pref !== 'any') {
    const sane = r => okKm(r) && r.ovl <= 0.5 && r.traffic / r.km <= 0.2 && (r.own || cityOk(r)) && upOk(r);
    const flatKm = r => r.flat?.km ?? 0;
    const all = [...out, ...fresh];
    const pick = list => { const res = [];
      for (const r of list) if (!res.some(x => Math.abs(x.km - r.km) < 1 && Math.abs(x.up - r.up) < 15)) res.push(r);
      return res; };
    let res = pick([...out.filter(r => r.fits && sane(r)), ...fresh.filter(r => r.fits && sane(r)).sort((a, b) => b.score - a.score)]);
    // Si nada cumple del todo: las 2 que más se acercan, avisando de lo que les falta.
    if (!res.length) res = pick(all.filter(r => okKm(r) && (r.own || cityOk(r)) && r.traffic / r.km <= 0.35 && (pref === 'flat' ? (r.plan ? fitOf(r) >= 0.4 : flatKm(r) >= 3) && upOk(r, 1.3) : r.climbMin >= need.min * 0.5))
      .sort((a, b) => pref === 'flat' ? (fitOf(b) - fitOf(a)) || flatKm(b) - flatKm(a) : b.climbMin - a.climbMin)).slice(0, 2).map(r => ({ ...r, partial: true }));
    // Gorka prefiere una ruta con algo de ciudad o con otros km antes que ninguna: las 2 que mejor cumplen, avisando.
    if (!res.length) res = pick(all.filter(r => r.km >= km * 0.7 && r.km <= km * 1.35 && r.traffic / r.km <= 0.35 && (pref === 'flat' ? (r.plan ? fitOf(r) >= 0.25 : flatKm(r) >= 2) && upOk(r, 1.6) : r.climbMin >= need.min * 0.4))
      .sort((a, b) => pref === 'flat' ? (fitOf(b) * 10 + flatKm(b) - b.up / b.km / 3) - (fitOf(a) * 10 + flatKm(a) - a.up / a.km / 3) : b.climbMin - a.climbMin)).slice(0, 2).map(r => ({ ...r, partial: true }));
    if (!res.length) throw fail(pref === 'flat'
      ? 'No he encontrado ninguna ruta con un tramo llano largo fuera de la ciudad a esta distancia. Prueba con más km o con otro punto de salida.'
      : 'No he encontrado ningún puerto que dure lo que piden las series a esta distancia. Prueba con más km o con otro punto de salida.');
    return Object.assign(res.slice(0, 3), { suggestKm: res.every(r => r.partial) ? more() : null });
  }
  // Rutas libres: nunca rutas rotas, demasiado cortas o largas, con tráfico, idas y vueltas o ciudad de sobra.
  const pool = fresh.filter(r => okKm(r) && upOk(r) && r.traffic / r.km <= 0.2 && r.ovl <= 0.35 && cityOk(r))
    .sort((a, b) => b.score - a.score);
  // Sin ninguna buena: las 2 con menos ciudad (avisando), mejor que ninguna.
  if (!ownOk.length && !pool.length) pool.push(...fresh.filter(r => r.km >= km * 0.7 && r.km <= km * 1.35 && upOk(r, 1.6) && r.traffic / r.km <= 0.35 && r.ovl <= 0.7)
    .sort((a, b) => (a.cityKm + a.up / 40) / a.km - (b.cityKm + b.up / 40) / b.km).slice(0, 2).map(r => ({ ...r, partial: true })));
  if (!ownOk.length && !pool.length) throw fail(ctx.minCity > km * 0.5
    ? `Desde aquí hacen falta unos ${Math.round(ctx.minCity)} km solo para salir de la ciudad y volver: con ${km} km no da. Prueba con más km o con otro punto de salida.`
    : 'No he encontrado ninguna ruta que salga rápido de la ciudad y sin tráfico con esos km. Prueba con otros km o con otro punto de salida.');
  // Tus salidas van primero, salvo que una ruta nueva sea claramente mejor.
  const ownBest = ownOk.length ? Math.max(...ownOk.map(o => o.score)) : -Infinity;
  const better = pool.filter(r => r.score > ownBest + 2);
  const list = [...better, ...ownOk, ...pool.filter(r => !better.includes(r))].slice(0, 3);
  return Object.assign(list, { suggestKm: list.every(r => r.partial) ? more() : null });
}
