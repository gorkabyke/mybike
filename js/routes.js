// Rutas: generación de vueltas circulares con BRouter, mapa con MapLibre y exportación GPX.
import * as store from './store.js';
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

// ---------- GPX ----------
export function toGPX(name, coords) {
  const pts = coords.map(([lon, lat, ele]) => `<trkpt lat="${lat}" lon="${lon}">${ele != null ? `<ele>${ele}</ele>` : ''}</trkpt>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="MyBike" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${name}</name></metadata><trk><name>${name}</name><trkseg>${pts}</trkseg></trk></gpx>\n`;
}

// Perfil de altimetría.
function profileChart(coords) {
  let d = 0; const pts = coords.map((c, i) => { if (i) d += hav(coords[i - 1], c); return [d, c[2] ?? 0]; });
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(lo + 50, ...pts.map(p => p[1]));
  const step = Math.max(1, Math.floor(pts.length / 300));
  const path = pts.filter((_, i) => i % step === 0).map(([x, y], i) => `${i ? 'L' : 'M'}${(x / d * 300).toFixed(1)} ${(78 - (y - lo) / (hi - lo) * 70).toFixed(1)}`).join('');
  return `<svg class="chart" viewBox="0 0 300 80" preserveAspectRatio="none"><path d="${path}L300 80L0 80Z" fill="rgba(255,106,26,.25)" stroke="#ff6a1a" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>
    <p class="muted small">Altitud ${Math.round(lo)}–${Math.round(hi)} m</p>`;
}
function hav([a, b], [c, d]) {
  const x = Math.sin(rad(d - b) / 2) ** 2 + Math.cos(rad(b)) * Math.cos(rad(d)) * Math.sin(rad(c - a) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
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

// ---------- Pantalla ----------
export async function routesScreen(profile, session, back) {
  const pref = terrainFor(session?.id);
  const mins = session ? metrics(buildSession(session.id, session.min)).min : 90;
  let km = Math.round(mins / 60 * (pref === 'climb' ? 20 : SPEED));
  let start = await defaultStart(profile), routes = [], sel = 0, map;

  show(`<section class="routes">
      <button class="back" data-back>‹ Volver</button>
      <p class="kicker">Ruta</p>
      <h1>${session ? WORKOUTS[session.id].name : 'Ruta libre'}</h1>
      <p class="muted">${session ? `${fmtDate(session.date, { weekday: 'long', day: 'numeric', month: 'short' })} · ${hm(mins)} · ` : ''}${TERRAIN_TXT[pref]}</p>
      <div id="map" class="map"><p class="muted center">Cargando mapa…</p></div>
      <p class="muted small">Toca el mapa para cambiar el punto de salida.</p>
      <div class="routebar">
        <button class="btn ghost" data-gps>📍 Mi ubicación</button>
        <div class="inp-unit"><input type="number" inputmode="numeric" name="km" value="${km}" min="10" max="250"><span>km</span></div>
      </div>
      <button class="btn wide" data-gen>Generar rutas</button>
      <p class="msg"></p>
      <div class="rlist"></div>
      <div class="rdetail"></div>
    </section>`, async e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.hasAttribute('data-back')) return back();
    if (t.hasAttribute('data-gps')) return gps();
    if (t.hasAttribute('data-gen')) return gen();
    if (t.dataset.r != null) { sel = +t.dataset.r; return draw(); }
    if (t.hasAttribute('data-gpx')) {
      const name = `MyBike ${session ? WORKOUTS[session.id].name : 'ruta'} ${routes[sel].km.toFixed(0)} km`;
      return shareFile(new File([toGPX(name, routes[sel].coords)], `${name.replace(/\s+/g, '-')}.gpx`, { type: 'application/gpx+xml' }));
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
      if (routes.length) draw();
    });
    window._mbMarker = marker;
  } catch { msg('No se pudo cargar el mapa. Las rutas se pueden generar igualmente.'); }

  function fc() {
    return { type: 'FeatureCollection', features: routes.map((r, i) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: r.coords.map(c => [c[0], c[1]]) },
      properties: { color: COLORS[i], width: i === sel ? 6 : 3, op: i === sel ? 1 : 0.55 } })).sort((a, b) => a.properties.width - b.properties.width) };
  }

  function gps() {
    if (!navigator.geolocation) return msg('Este dispositivo no permite la ubicación.');
    navigator.geolocation.getCurrentPosition(async p => {
      start = [+p.coords.longitude.toFixed(5), +p.coords.latitude.toFixed(5)];
      await store.set('routeStart', start);
      window._mbMarker?.setLngLat(start); map?.flyTo({ center: start, zoom: 11 });
    }, () => msg('No se pudo obtener tu ubicación. Revisa los permisos de Safari.'), { enableHighAccuracy: true, timeout: 10000 });
  }

  async function gen() {
    km = +document.querySelector('[name=km]').value || km;
    msg('Calculando rutas… puede tardar unos segundos.');
    document.querySelector('.rlist').innerHTML = ''; document.querySelector('.rdetail').innerHTML = '';
    try {
      routes = await generate(start, km, { pref, avoidTraffic: profile.answers.avoidTraffic });
      sel = 0; msg(''); draw();
    } catch (err) { msg(err.message); }
  }

  function draw() {
    const tags = routes.map((r, i) => pref === 'climb' && i === 0 ? 'Más subida' : pref === 'flat' && i === 0 ? 'Más llana' : '');
    document.querySelector('.rlist').innerHTML = routes.map((r, i) => `<button class="card session${i === sel ? ' sel' : ''}" data-r="${i}">
      <b><i class="dot" style="background:${COLORS[i]}"></i>Ruta ${'ABC'[i]}${tags[i] ? ` <span class="st ok">${tags[i]}</span>` : ''}</b>
      <span class="muted">${r.km.toFixed(1)} km · ${Math.round(r.up)} m+ · ~${hm(estMinutes(r.km, r.up))}</span></button>`).join('');
    const r = routes[sel];
    document.querySelector('.rdetail').innerHTML = `<div class="card"><h2>Perfil de la ruta ${'ABC'[sel]}</h2>${profileChart(r.coords)}</div>
      <button class="btn wide" data-gpx>Exportar GPX para el ciclocomputador</button>`;
    if (map?.getSource('routes')) {
      map.getSource('routes').setData(fc());
      const lons = r.coords.map(c => c[0]), lats = r.coords.map(c => c[1]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 30 });
    }
  }
}
