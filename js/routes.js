// Rutas: vueltas circulares con BRouter, rutas alrededor de puertos y llanos, favoritas, mapa (MapLibre) y GPX.
import * as store from './store.js';
import { hav, detectClimbs, detectFlats, speedAt, climbMinutes, reverse } from './climbs.js';
import { show, hm, fmtDate } from './ui.js';
import { WORKOUTS, buildSession, metrics } from './workouts.js';
import { shareFile } from './export.js';

const BROUTER = 'https://brouter.de/brouter';
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const COLORS = ['#ff6a1a', '#5aa0ff', '#36c28a'];
const SPEED = 25;                                    // km/h medios estimados en llano

// ---------- Geometría ----------
const R = 6371, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
function dest([lon, lat], bearing, km) {
  const d = km / R, b = rad(bearing), f1 = rad(lat), l1 = rad(lon);
  const f2 = Math.asin(Math.sin(f1) * Math.cos(d) + Math.cos(f1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(f1), Math.cos(d) - Math.sin(f1) * Math.sin(f2));
  return [+deg(l2).toFixed(5), +deg(f2).toFixed(5)];
}
export const estMinutes = (km, up) => Math.round((km / SPEED + up / 1000 * 0.35) * 60);

// ---------- BRouter ----------
async function brouter(points, profile) {
  const url = `${BROUTER}?lonlats=${points.map(p => p.join(',')).join('|')}&profile=${profile}&alternativeidx=0&format=geojson`;
  const r = await fetch(url);
  if (!r.ok) throw new Error((await r.text()).slice(0, 120) || `BRouter ${r.status}`);
  const f = (await r.json()).features[0];
  return { coords: f.geometry.coordinates, km: +f.properties['track-length'] / 1000, up: +f.properties['filtered ascend'] };
}

// Vuelta circular: el punto de salida está sobre un círculo; 3 puntos de paso más sobre ese círculo.
async function loop(start, km, bearing, profile) {
  let r = km / (2 * Math.PI) / 1.25, best = null;
  for (let tryN = 0; tryN < 2; tryN++) {
    const c = dest(start, bearing, r);
    const pts = [start, ...[1, 2, 3].map(k => dest(c, bearing + 180 + k * 90, r)), start];
    const route = await brouter(pts, profile);
    if (!best || Math.abs(route.km - km) < Math.abs(best.km - km)) best = route;
    if (Math.abs(route.km - km) / km < 0.12) break;
    r *= km / route.km;
  }
  return best;
}

export async function generate(start, km, opts = {}) {
  const prof = opts.avoidTraffic ? 'fastbike-lowtraffic' : 'fastbike';
  const b0 = opts.seed ?? Math.floor(Math.random() * 360);
  const tryProfile = async b => { try { return await loop(start, km, b, prof); } catch (e) { if (prof !== 'fastbike') return loop(start, km, b, 'fastbike'); throw e; } };
  const res = await Promise.allSettled([0, 120, 240].map(d => tryProfile((b0 + d) % 360)));
  const ok = res.filter(r => r.status === 'fulfilled').map(r => r.value);
  if (!ok.length) throw new Error('No se pudo calcular ninguna ruta. Comprueba la conexión o prueba otro punto de salida.');
  // Orden según la sesión: subida → más desnivel; series en llano → menos desnivel por km.
  ok.sort((a, b) => opts.pref === 'climb' ? b.up - a.up : opts.pref === 'flat' ? a.up / a.km - b.up / b.km : Math.abs(a.km - km) - Math.abs(b.km - km));
  return ok;
}

// Preferencia de terreno según el tipo de sesión.
export function terrainFor(id) {
  if (!id) return 'any';
  const w = WORKOUTS[id];
  if (w.climb) return 'climb';
  return ['thr', 'hi', 'test'].includes(w.kind) || ['ss', 'tempo'].includes(id) ? 'flat' : 'any';
}
const TERRAIN_TXT = { climb: 'Busca la ruta con más subida para hacer las series en un puerto.', flat: 'Prioriza la ruta más llana para hacer las series sin interrupciones.', any: 'Ruta a ritmo libre.' };

// ---------- Qué pide la sesión al terreno ----------
// Serie más larga (bloques seguidos por encima del 80 % FTP) y potencia media de esa serie.
export function sessionNeed(session, profile) {
  const kg = (+profile.answers?.weight || 72) + 9, ftp = profile.ftp || 200;
  if (!session) return { min: 0, watts: ftp * 0.7, kg, n: 0 };
  const blocks = buildSession(session.id, session.min);
  let best = { min: 0, pct: 0 }, cur = { min: 0, w: 0 }, n = 0;
  for (const b of blocks) {
    if (b.pct >= 80) { if (!cur.min) n++; cur.min += b.min; cur.w += b.min * b.pct; if (cur.min > best.min) best = { min: cur.min, pct: cur.w / cur.min }; }
    else cur = { min: 0, w: 0 };
  }
  return { min: Math.round(best.min), watts: Math.round(ftp * (best.pct || 70) / 100), kg, n };
}

const bearing = ([a, b], [c, d]) => (deg(Math.atan2(Math.sin(rad(c - a)) * Math.cos(rad(d)),
  Math.cos(rad(b)) * Math.sin(rad(d)) - Math.sin(rad(b)) * Math.cos(rad(d)) * Math.cos(rad(c - a)))) + 360) % 360;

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
// Altitud de muchos puntos a la vez (descarga solo los tiles necesarios).
async function elevations(points) {
  const xy = points.map(tileXY), need = new Set(xy.map(([x, y]) => `${Math.floor(x)}/${Math.floor(y)}`));
  const got = new Map(await Promise.all([...need].map(async k => [k, await loadTile(...k.split('/').map(Number))])));
  return xy.map(([x, y]) => { const t = got.get(`${Math.floor(x)}/${Math.floor(y)}`);
    return t[Math.min(255, Math.floor((y % 1) * 256)) * 256 + Math.min(255, Math.floor((x % 1) * 256))]; });
}

// Cimas con desnivel suficiente cerca del punto de salida (máximos locales del relieve).
async function demSummits(start, radius) {
  const step = 0.5, N = Math.ceil(radius / step), pts = [];
  const kmLat = 1 / 111.2, kmLon = 1 / (111.2 * Math.cos(rad(start[1])));
  for (let i = -N; i <= N; i++) for (let j = -N; j <= N; j++) pts.push([start[0] + j * step * kmLon, start[1] + i * step * kmLat]);
  const e = await elevations(pts), W = 2 * N + 1, at = (i, j) => e[(i + N) * W + (j + N)];
  const out = [];
  for (let i = -N + 8; i <= N - 8; i++) for (let j = -N + 8; j <= N - 8; j++) {
    if (Math.hypot(i, j) * step > radius) continue;
    const h = at(i, j); let top = true, low = h;
    for (let a = -8; a <= 8 && top; a++) for (let b = -8; b <= 8; b++) {
      const v = at(i + a, j + b);
      if (Math.abs(a) <= 4 && Math.abs(b) <= 4 && v > h) { top = false; break; }
      low = Math.min(low, v);
    }
    if (top && h - low >= 80) out.push({ pos: pts[(i + N) * W + (j + N)].map(v => +v.toFixed(5)), gain: Math.round(h - low), name: null });
  }
  return out;
}

// Puertos de montaña de OpenStreetMap (nodos de carretera con mountain_pass=yes).
async function osmPasses(start, radius) {
  const q = `[out:json][timeout:15];node["mountain_pass"="yes"](around:${Math.round(radius * 1000)},${start[1]},${start[0]});out;`;
  const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout?.(10000) });
  if (!r.ok) throw new Error('overpass');
  return (await r.json()).elements.map(n => ({ pos: [+n.lon.toFixed(5), +n.lat.toFixed(5)], name: n.tags?.name ?? null, pass: true }));
}

// Vuelta que pasa por un punto: salida → lateral → punto → otro lateral → salida.
async function loopVia(start, P, km, profile) {
  const d = hav(start, P), b = bearing(start, P), mid = dest(start, b, d / 2);
  let h = Math.sqrt(Math.max(0, (km / 1.25 / 4) ** 2 - (d / 2) ** 2)) || 0.3, best = null;
  for (let tryN = 0; tryN < 2; tryN++) {
    const pts = [start, dest(mid, b + 90, h), P, dest(mid, b - 90, h), start];
    const route = await brouter(pts, profile);
    if (!best || Math.abs(route.km - km) < Math.abs(best.km - km)) best = route;
    if (Math.abs(route.km - km) / km < 0.15 || route.km > km) break;
    h = h * 1.6 + 1;
  }
  return best;
}

const withProfile = async (fn, prof) => { try { return await fn(prof); } catch (e) { if (prof !== 'fastbike') return fn('fastbike'); throw e; } };

// Rutas diseñadas alrededor de un puerto que dure al menos lo que la serie más larga.
export async function generateClimb(start, km, need, opts = {}) {
  const prof = opts.avoidTraffic ? 'fastbike-lowtraffic' : 'fastbike';
  const radius = Math.min(30, km * 0.42);
  const needGain = Math.max(100, need.min / 60 * speedAt(need.watts, 6, need.kg) * 60);   // m de desnivel para la serie (al 6 %)
  const [passes, summits] = await Promise.all([osmPasses(start, radius).catch(() => []), demSummits(start, radius).catch(() => [])]);
  if (passes.length) { const g = await elevations(passes.map(p => p.pos)).catch(() => null); passes.forEach((p, i) => p.ele = g?.[i]); }
  const cands = [];
  for (const c of [...passes, ...summits.sort((a, b) => Math.abs(Math.log(a.gain / needGain)) - Math.abs(Math.log(b.gain / needGain)))]) {
    const d = hav(start, c.pos);
    if (d < 1.5 || d > km / 1.25 / 2 || cands.some(o => hav(o.pos, c.pos) < 3)) continue;
    cands.push(c);
    if (cands.length >= 5) break;
  }
  const res = await Promise.allSettled(cands.map(c => withProfile(p => loopVia(start, c.pos, km, p), prof).then(r => ({ ...r, via: c }))));
  const routes = [];
  for (const r of res.filter(x => x.status === 'fulfilled').map(x => x.value)) {
    // Se prueba en los dos sentidos: cada uno sube el puerto por una vertiente distinta.
    const opts2 = [r, reverse(r)].map(o => { const climbs = detectClimbs(o.coords);
      const best = climbs.map(c => ({ c, t: climbMinutes(c, need.watts, need.kg) })).sort((a, b) => b.t - a.t)[0];
      return { ...o, climbs, climb: best?.c ?? null, climbMin: best ? Math.round(best.t) : 0 }; });
    routes.push(opts2.sort((a, b) => fitClimb(b, need) - fitClimb(a, need))[0]);
  }
  const ok = routes.filter(r => r.climb && r.km < km * 1.6);
  ok.sort((a, b) => fitClimb(b, need) - fitClimb(a, need) || Math.abs(a.km - km) - Math.abs(b.km - km));
  return ok;
}
// Puntuación: el puerto debe durar al menos la serie; mejor si cabe más de una; penaliza alejarse del km objetivo.
const fitClimb = (r, need) => !r.climb ? 0 : Math.min(r.climbMin / Math.max(need.min, 5), 2) * 10 + Math.min(r.climb.gain / 100, 5);

// Rutas con el tramo llano más largo: se elige primero la dirección con menos relieve.
export async function generateFlat(start, km, need, opts = {}) {
  const prof = opts.avoidTraffic ? 'fastbike-lowtraffic' : 'fastbike';
  const r0 = km / (2 * Math.PI) / 1.25, b0 = opts.seed ?? Math.floor(Math.random() * 45);
  let bearings = [0, 45, 90, 135, 180, 225, 270, 315].map(b => (b + b0) % 360);
  try {
    const rings = bearings.map(b => { const c = dest(start, b, r0); return Array.from({ length: 24 }, (_, k) => dest(c, k * 15, r0)); });
    const e = await elevations(rings.flat());
    const rough = rings.map((ring, i) => ring.reduce((s, _, k) => s + Math.abs(e[i * 24 + k] - e[i * 24 + (k + 1) % 24]), 0));
    bearings = bearings.map((b, i) => [b, rough[i]]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
  } catch {}
  const pick = bearings.slice(0, 4);
  const res = await Promise.allSettled(pick.map(b => withProfile(p => loop(start, km, b, p), prof)));
  const needKm = need.min / 60 * speedAt(need.watts, 0, need.kg);
  const ok = res.filter(r => r.status === 'fulfilled').map(r => ({ ...r.value, climbs: detectClimbs(r.value.coords), flats: detectFlats(r.value.coords) }));
  if (!ok.length) throw new Error('No se pudo calcular ninguna ruta. Comprueba la conexión o prueba otro punto de salida.');
  const score = r => Math.min((r.flats[0]?.km ?? 0) / Math.max(needKm, 2), 2) * 10 - r.up / r.km;
  return ok.sort((a, b) => score(b) - score(a)).slice(0, 3).map(r => ({ ...r, flat: r.flats[0] ?? null, needKm }));
}

// ---------- GPX ----------
export function toGPX(name, coords) {
  const pts = coords.map(([lon, lat, ele]) => `<trkpt lat="${lat}" lon="${lon}">${ele != null ? `<ele>${ele}</ele>` : ''}</trkpt>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="MyBike" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${name}</name></metadata><trk><name>${name}</name><trkseg>${pts}</trkseg></trk></gpx>\n`;
}

// Perfil de altimetría con las subidas (naranja) y el tramo llano para las series (verde) sombreados.
function profileChart(coords, marks = []) {
  let d = 0; const pts = coords.map((c, i) => { if (i) d += hav(coords[i - 1], c); return [d, c[2] ?? 0]; });
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(lo + 50, ...pts.map(p => p[1]));
  const step = Math.max(1, Math.floor(pts.length / 300));
  const X = km => (km / d * 300).toFixed(1);
  const path = pts.filter((_, i) => i % step === 0).map(([x, y], i) => `${i ? 'L' : 'M'}${X(x)} ${(78 - (y - lo) / (hi - lo) * 70).toFixed(1)}`).join('');
  const bands = marks.map(m => `<rect x="${X(m.startKm)}" y="0" width="${(X(m.endKm) - X(m.startKm)).toFixed(1)}" height="80" fill="${m.color}" opacity=".22"/>`).join('');
  const labels = marks.map(m => `<span style="left:${(m.startKm + m.endKm) / 2 / d * 100}%;color:${m.color}">${m.label}</span>`).join('');
  return `<div class="pchart"><svg class="chart" viewBox="0 0 300 80" preserveAspectRatio="none">${bands}<path d="${path}L300 80L0 80Z" fill="rgba(255,106,26,.25)" stroke="#ff6a1a" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>${labels}</div>
    <p class="muted small">Altitud ${Math.round(lo)}–${Math.round(hi)} m · ${d.toFixed(0)} km</p>`;
}

// ---------- Mapa (MapLibre, cargado bajo demanda) ----------
function loadMapLib() {
  if (window.maplibregl) return Promise.resolve();
  return new Promise((ok, ko) => {
    const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'vendor/maplibre-gl.css' });
    const js = Object.assign(document.createElement('script'), { src: 'vendor/maplibre-gl.js', onload: ok, onerror: ko });
    document.head.append(css, js);
  });
}

async function geocode(q) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=es&q=${encodeURIComponent(q)}`);
  const j = await r.json();
  if (!j[0]) throw new Error(`No encuentro "${q}" en el mapa.`);
  return [+(+j[0].lon).toFixed(5), +(+j[0].lat).toFixed(5)];
}

// Punto de salida guardado; si no hay, la zona base del perfil.
async function defaultStart(profile) {
  const saved = await store.get('routeStart');
  if (saved) return saved;
  if (profile.answers.baseZone) try { const p = await geocode(profile.answers.baseZone); await store.set('routeStart', p); return p; } catch {}
  return [2.1734, 41.3851];   // Barcelona por defecto
}

// ---------- Favoritas ----------
const favs = async () => (await store.get('favRoutes')) ?? [];
async function saveFav(r, name, sessionId) {
  const list = await favs();
  const coords = r.coords.map(([a, b, e]) => [+a.toFixed(5), +b.toFixed(5), e != null ? Math.round(e) : null]);
  list.unshift({ id: Date.now().toString(36), name, date: new Date().toISOString(), session: sessionId ?? null, km: +r.km.toFixed(1), up: Math.round(r.up), coords });
  await store.set('favRoutes', list);
}
async function delFav(id) { await store.set('favRoutes', (await favs()).filter(f => f.id !== id)); }

const n1 = v => v.toLocaleString('es-ES', { maximumFractionDigits: 1 });
const climbTxt = c => `${n1(c.km)} km al ${n1(c.avg)} % (máx ${n1(c.max)} %) · ${c.gain} m${c.cat ? ` · ${c.cat} cat.` : ''}`;

// ---------- Pantalla ----------
export async function routesScreen(profile, session, back) {
  const pref = terrainFor(session?.id);
  const need = sessionNeed(session, profile);
  const mins = session ? metrics(buildSession(session.id, session.min)).min : 90;
  let km = Math.round(mins / 60 * (pref === 'climb' ? 20 : SPEED));
  let start = await defaultStart(profile), routes = [], sel = 0, map, favMode = false;
  const intro = pref === 'climb' && need.min ? `Busca un puerto cercano de al menos ${hm(need.min)} de subida para las series.`
    : pref === 'flat' && need.min ? `Busca el tramo llano más largo para series de ${hm(need.min)}.` : TERRAIN_TXT[pref];

  show(`<section class="routes">
      <button class="back" data-back>‹ Volver</button>
      <p class="kicker">Ruta</p>
      <h1>${session ? WORKOUTS[session.id].name : 'Ruta libre'}</h1>
      <p class="muted">${session ? `${fmtDate(session.date, { weekday: 'long', day: 'numeric', month: 'short' })} · ${hm(mins)} · ` : ''}${intro}</p>
      <div id="map" class="map"><p class="muted center">Cargando mapa…</p></div>
      <p class="muted small">Toca el mapa para cambiar el punto de salida.</p>
      <div class="routebar">
        <button class="btn ghost" data-gps>📍 Mi ubicación</button>
        <div class="inp-unit"><input type="number" inputmode="numeric" name="km" value="${km}" min="10" max="250"><span>km</span></div>
      </div>
      <button class="btn wide" data-gen>Generar rutas</button>
      <button class="btn ghost wide favbtn" data-favs>★ Mis rutas favoritas</button>
      <p class="msg"></p>
      <div class="rlist"></div>
      <div class="rdetail"></div>
    </section>`, async e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.hasAttribute('data-back')) return back();
    if (t.hasAttribute('data-gps')) return gps();
    if (t.hasAttribute('data-gen')) return gen();
    if (t.hasAttribute('data-favs')) return showFavs();
    if (t.dataset.r != null) { sel = +t.dataset.r; return draw(); }
    if (t.dataset.fav != null) { const f = (await favs()).find(x => x.id === t.dataset.fav); routes = [analyze(f)]; sel = 0; favMode = f.id; return draw(); }
    if (t.hasAttribute('data-save')) {
      const inp = document.querySelector('[name=favname]'), name = inp.value.trim() || inp.placeholder;
      await saveFav(routes[sel], name, session?.id);
      t.textContent = '★ Guardada'; t.disabled = true; inp.disabled = true; return;
    }
    if (t.hasAttribute('data-del')) {
      if (!t.dataset.sure) { t.dataset.sure = 1; t.textContent = 'Pulsa otra vez para borrarla'; return; }
      await delFav(favMode); routes = []; favMode = false; document.querySelector('.rdetail').innerHTML = ''; updateMap(); return showFavs();
    }
    if (t.hasAttribute('data-gpx')) {
      const r = routes[sel], name = r.name ?? `MyBike ${session ? WORKOUTS[session.id].name : 'ruta'} ${r.km.toFixed(0)} km`;
      return shareFile(new File([toGPX(name, r.coords)], `${name.replace(/[\s/]+/g, '-')}.gpx`, { type: 'application/gpx+xml' }));
    }
  });

  const msg = m => { document.querySelector('.msg').textContent = m; };

  try {
    await loadMapLib();
    const el = document.getElementById('map'); el.innerHTML = '';
    map = new maplibregl.Map({ container: el, style: STYLE, center: start, zoom: 10, attributionControl: { compact: true } });
    const marker = new maplibregl.Marker({ color: '#ff6a1a' }).setLngLat(start).addTo(map);
    map.on('click', async ev => {
      start = [+ev.lngLat.lng.toFixed(5), +ev.lngLat.lat.toFixed(5)];
      marker.setLngLat(start); await store.set('routeStart', start);
    });
    map.on('load', () => {
      map.addSource('routes', { type: 'geojson', data: fc() });
      map.addLayer({ id: 'routes', type: 'line', source: 'routes', layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-opacity': ['get', 'op'] } });
      map.addSource('marks', { type: 'geojson', data: marksFc() });
      map.addLayer({ id: 'marks', type: 'line', source: 'marks', layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 9, 'line-opacity': 0.9 } });
      if (routes.length) draw();
    });
    window._mbMarker = marker;
  } catch { msg('No se pudo cargar el mapa. Las rutas se pueden generar igualmente.'); }

  function fc() {
    return { type: 'FeatureCollection', features: routes.map((r, i) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: r.coords.map(c => [c[0], c[1]]) },
      properties: { color: COLORS[i % 3], width: i === sel ? 6 : 3, op: i === sel ? 1 : 0.55 } })).sort((a, b) => a.properties.width - b.properties.width) };
  }
  // Tramos destacados de la ruta elegida: subidas y tramo llano para las series.
  function marks(r) {
    if (!r) return [];
    const m = (r.climbs ?? []).map((c, i) => ({ ...c, color: '#ff5a5a', label: `S${i + 1}` }));
    if (r.flat) m.push({ ...r.flat, color: '#36c28a', label: 'Llano' });
    return m;
  }
  function marksFc() {
    return { type: 'FeatureCollection', features: marks(routes[sel]).map(m => ({ type: 'Feature',
      geometry: { type: 'LineString', coordinates: routes[sel].coords.slice(m.from, m.to + 1).map(c => [c[0], c[1]]) }, properties: { color: m.color } })) };
  }
  function updateMap() {
    if (!map?.getSource('routes')) return;
    map.getSource('routes').setData(fc()); map.getSource('marks').setData(marksFc());
  }

  function gps() {
    if (!navigator.geolocation) return msg('Este dispositivo no permite la ubicación.');
    navigator.geolocation.getCurrentPosition(async p => {
      start = [+p.coords.longitude.toFixed(5), +p.coords.latitude.toFixed(5)];
      await store.set('routeStart', start);
      window._mbMarker?.setLngLat(start); map?.flyTo({ center: start, zoom: 11 });
    }, () => msg('No se pudo obtener tu ubicación. Revisa los permisos de Safari.'), { enableHighAccuracy: true, timeout: 10000 });
  }

  // Subidas y llanos de una ruta que no los trae calculados (favoritas, rutas libres).
  function analyze(r) {
    const climbs = r.climbs ?? detectClimbs(r.coords);
    const best = pref === 'climb' ? climbs.map(c => ({ c, t: climbMinutes(c, need.watts, need.kg) })).sort((a, b) => b.t - a.t)[0] : null;
    return { ...r, climbs, climb: r.climb ?? best?.c ?? null, climbMin: r.climbMin ?? (best ? Math.round(best.t) : 0),
      flat: r.flat ?? (pref === 'flat' ? detectFlats(r.coords)[0] ?? null : null) };
  }

  async function gen() {
    km = +document.querySelector('[name=km]').value || km;
    favMode = false;
    msg(pref === 'climb' ? 'Buscando puertos cerca y calculando rutas… puede tardar unos segundos.' : 'Calculando rutas… puede tardar unos segundos.');
    document.querySelector('.rlist').innerHTML = ''; document.querySelector('.rdetail').innerHTML = '';
    const o = { pref, avoidTraffic: profile.answers.avoidTraffic };
    try {
      if (pref === 'climb') {
        routes = await generateClimb(start, km, need, o).catch(() => []);
        // Si no hay puertos que encajen, se completa con vueltas normales con la máxima subida.
        if (routes.length < 2) routes = [...routes, ...(await generate(start, km, o)).map(analyze)].slice(0, 3);
        else routes = routes.slice(0, 3);
      } else if (pref === 'flat') routes = await generateFlat(start, km, need, o);
      else routes = (await generate(start, km, o)).map(analyze);
      sel = 0; msg(pref === 'climb' && !routes[0]?.via ? 'No he encontrado un puerto adecuado a tu distancia: te propongo las vueltas con más subida.' : ''); draw();
    } catch (err) { msg(err.message); }
  }

  async function showFavs() {
    const list = await favs();
    document.querySelector('.rdetail').innerHTML = '';
    document.querySelector('.rlist').innerHTML = `<h2>Rutas favoritas</h2>` + (list.length ? list.map(f => `<button class="card session" data-fav="${f.id}">
      <b>★ ${esc(f.name)}</b><span class="muted">${n1(f.km)} km · ${f.up} m+ · ~${hm(estMinutes(f.km, f.up))} · ${fmtDate(f.date, { day: 'numeric', month: 'short' })}</span></button>`).join('')
      : '<p class="muted">Aún no tienes rutas guardadas. Genera una y pulsa "Guardar".</p>');
  }

  function draw() {
    const r = routes[sel];
    const tag = (x, i) => x.via ? `${x.via.name ? esc(x.via.name) : x.via.pass ? 'Puerto' : 'Subida'}` : pref === 'flat' && x.flat ? `Llano ${n1(x.flat.km)} km` : pref === 'climb' && i === 0 ? 'Más subida' : '';
    const sub = x => x.climb ? ` · subida de ${x.climbMin}′` : '';
    document.querySelector('.rlist').innerHTML = favMode ? '' : routes.map((x, i) => `<button class="card session${i === sel ? ' sel' : ''}" data-r="${i}">
      <b><i class="dot" style="background:${COLORS[i % 3]}"></i>Ruta ${'ABC'[i]}${tag(x, i) ? ` <span class="st ok">${tag(x, i)}</span>` : ''}</b>
      <span class="muted">${n1(x.km)} km · ${Math.round(x.up)} m+ · ~${hm(estMinutes(x.km, x.up))}${sub(x)}</span></button>`).join('');
    const ms = marks(r);
    document.querySelector('.rdetail').innerHTML = `<div class="card"><h2>${favMode ? '★ ' + esc(r.name) : `Perfil de la ruta ${'ABC'[sel]}`}</h2>${profileChart(r.coords, ms)}
        ${favMode ? `<p class="muted small">${n1(r.km)} km · ${r.up} m+ · ~${hm(estMinutes(r.km, r.up))}</p>` : ''}</div>
      ${seriesHint(r)}
      ${r.climbs.length ? `<div class="card"><h2>Subidas</h2><table class="zones"><tbody>${r.climbs.map((c, i) => `
        <tr><td class="zid" style="color:#ff5a5a">S${i + 1}</td><td>km ${n1(c.startKm)}–${n1(c.endKm)}<br><span class="muted small">${climbTxt(c)}</span></td>
        <td class="num">~${Math.round(climbMinutes(c, need.watts, need.kg))}′</td></tr>`).join('')}</tbody></table>
        <p class="muted small">Tiempo estimado a ${need.watts} W${profile.ftpEstimated ? ' (FTP estimado)' : ''}.</p></div>` : ''}
      <button class="btn wide" data-gpx>Exportar GPX para el ciclocomputador</button>
      ${favMode ? '<button class="btn ghost wide" data-del>Borrar de favoritas</button>'
        : `<div class="routebar"><input name="favname" maxlength="60" placeholder="${esc(`${session ? WORKOUTS[session.id].name : 'Ruta'} ${r.km.toFixed(0)} km`)}"><button class="btn ghost" data-save>☆ Guardar</button></div>`}`;
    updateMap();
    if (map?.getSource('routes')) {
      const lons = r.coords.map(c => c[0]), lats = r.coords.map(c => c[1]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 30 });
    }
  }

  // Dónde hacer las series en la ruta elegida.
  function seriesHint(r) {
    if (!session || !need.min || favMode) return '';
    const reps = need.n > 1 ? `las ${need.n} series de ${hm(need.min)}` : `la serie de ${hm(need.min)}`;
    if (pref === 'climb' && r.climb) {
      const i = r.climbs.indexOf(r.climb), t = climbMinutes(r.climb, need.watts, need.kg);
      const kmSerie = need.min / 60 * speedAt(need.watts, r.climb.avg, need.kg);
      return `<div class="card hint"><h2>Dónde hacer las series</h2><p>Haz ${reps} en la <b>subida S${i + 1}</b> (km ${n1(r.climb.startKm)}): ${climbTxt(r.climb).replace(/\.$/, "")}.
        ${t >= need.min * 1.6 ? `Cada serie cubre unos ${n1(kmSerie)} km de subida.` : ''} ${need.n > 1 ? 'Baja recuperando y repite.' : ''}
        ${t < need.min ? `Es algo corta (~${Math.round(t)}′): termina cada serie en el llano de después.` : ''}</p></div>`;
    }
    if (pref === 'flat' && r.flat) {
      const t = r.flat.km / speedAt(need.watts, 0, need.kg) * 60;
      return `<div class="card hint"><h2>Dónde hacer las series</h2><p>Haz ${reps} en el <b>tramo llano</b> del km ${n1(r.flat.startKm)} al ${n1(r.flat.endKm)}
        (${n1(r.flat.km)} km, unos ${Math.round(t)}′ a ritmo de serie).${t < need.min ? ' No llega a una serie entera: enlázala con el tramo siguiente.' : ''}</p></div>`;
    }
    return '';
  }
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
