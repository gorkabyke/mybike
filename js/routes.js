// Rutas: vueltas circulares con BRouter, rutas alrededor de puertos y llanos, favoritas, mapa (MapLibre) y GPX.
import * as store from './store.js';
import { hav, detectClimbs, detectFlats, speedAt, climbMinutes } from './climbs.js';
import { planRoutes, terrainFor, sessionNeed, estMinutes, SPEED, setOrsKey } from './planner.js';
import { syncTracks, rideStream } from './strava.js';
import { show, hm, fmtDate } from './ui.js';
import { WORKOUTS, buildSession, metrics, target, ZONE_COLORS } from './workouts.js';
import { placeSession } from './session.js';
import { shareFile } from './export.js';

const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const COLORS = ['#ff6a1a', '#5aa0ff', '#36c28a', '#d94bd6'];
const R = 6371, rad = d => d * Math.PI / 180;
const TERRAIN_TXT = { climb: 'Busca la ruta con más subida para hacer las series en un puerto.', flat: 'Prioriza la ruta más llana para hacer las series sin interrupciones.', any: 'Ruta a ritmo libre.' };

// ---------- GPX ----------
export function toGPX(name, coords, wpts = []) {
  const wp = wpts.map(w => `<wpt lat="${w.lat}" lon="${w.lon}"><name>${w.name.replace(/[&<>]/g, '')}</name></wpt>`).join('');
  const pts = coords.map(([lon, lat, ele]) => `<trkpt lat="${lat}" lon="${lon}">${ele != null ? `<ele>${ele}</ele>` : ''}</trkpt>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="MyBike" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${name}</name></metadata>${wp}<trk><name>${name}</name><trkseg>${pts}</trkseg></trk></gpx>\n`;
}

// Perfil de altimetría con las subidas (naranja) y el tramo llano para las series (verde) sombreados.
function profileChart(coords, marks = []) {
  let d = 0; const pts = coords.map((c, i) => { if (i) d += hav(coords[i - 1], c); return [d, c[2] ?? 0]; });
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(lo + 50, ...pts.map(p => p[1]));
  const step = Math.max(1, Math.floor(pts.length / 300));
  const X = km => (km / d * 300).toFixed(1);
  const path = pts.filter((_, i) => i % step === 0).map(([x, y], i) => `${i ? 'L' : 'M'}${X(x)} ${(78 - (y - lo) / (hi - lo) * 70).toFixed(1)}`).join('');
  const bands = marks.map(m => `<rect x="${X(m.startKm)}" y="0" width="${(X(m.endKm) - X(m.startKm)).toFixed(1)}" height="80" fill="${m.color}" opacity="${m.op ?? 0.22}"/>`).join('');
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
export { terrainFor, estMinutes };
export async function routesScreen(profile, session, back) {
  const pref = terrainFor(session?.id);
  const need = sessionNeed(session, profile);
  const mins = session ? metrics(buildSession(session.id, session.min)).min : 90;
  const spec = need.spec;
  let km = Math.round(spec && pref !== 'climb' ? spec.flatKm : mins / 60 * (pref === 'climb' ? 20 : SPEED));
  let start = await defaultStart(profile), routes = [], sel = 0, map, favMode = false;
  const intro = pref === 'climb' && need.min ? `Busca un puerto cercano de al menos ${hm(need.min)} de subida para las series.`
    : pref === 'flat' && need.min ? `Busca el tramo llano más largo para series de ${hm(need.min)}.` : TERRAIN_TXT[pref];

  show(`<section class="routes">
      <button class="back" data-back>‹ Volver</button>
      <p class="kicker">Ruta</p>
      <h1>${session ? WORKOUTS[session.id].name : 'Ruta libre'}</h1>
      <p class="muted">${session ? `${fmtDate(session.date, { weekday: 'long', day: 'numeric', month: 'short' })} · ${hm(mins)} · ` : ''}${intro}</p>
      <div id="map" class="map"><p class="muted center">Cargando mapa…</p></div>
      <div class="mlegend"></div>
      <p class="muted small">Toca el mapa para cambiar el punto de salida.</p>
      <div class="routebar">
        <button class="btn ghost" data-gps>📍 Mi ubicación</button>
        <div class="inp-unit"><input type="number" inputmode="numeric" name="km" value="${km}" min="10" max="250"><span>km</span></div>
      </div>
      <button class="btn wide" data-gen>Generar rutas</button>
      <div class="actions"><button class="btn ghost" data-favs>★ Mis favoritas</button><button class="btn ghost" data-ors>⚙ Servicio de rutas</button></div>
      <div class="orsbox"></div>
      <p class="msg"></p>
      <div class="rlist"></div>
      <div class="rdetail"></div>
    </section>`, async e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.hasAttribute('data-back')) return back();
    if (t.hasAttribute('data-gps')) return gps();
    if (t.hasAttribute('data-gen')) return gen();
    if (t.hasAttribute('data-favs')) return showFavs();
    if (t.hasAttribute('data-ors')) return orsBox();
    if (t.hasAttribute('data-orssave')) {
      const k = document.querySelector('[name=orskey]').value.trim();
      await store.set('orsKey', k || null); setOrsKey(k); return orsBox(true);
    }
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
      const wpts = (r.plan?.segs ?? []).filter(x => x.work).map(x => ({ lon: r.coords[x.from][0], lat: r.coords[x.from][1], name: `${x.repeats ? 'Series' : 'S' + x.n} ${x.b.label} ${target(x.b, profile)}` }));
      return shareFile(new File([toGPX(name, r.coords, wpts)], `${name.replace(/[\s/]+/g, '-')}.gpx`, { type: 'application/gpx+xml' }));
    }
  });

  const msg = m => { document.querySelector('.msg').textContent = m; };
  setOrsKey(await store.get('orsKey'));

  async function orsBox(saved) {
    const k = await store.get('orsKey'), box = document.querySelector('.orsbox');
    if (box.innerHTML && !saved) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="card"><h2>Servicio de rutas</h2>
      <p class="small">${k ? '✓ Usando OpenRouteService (y BRouter de respaldo).' : 'Ahora se usa BRouter, gratuito pero a veces saturado.'}
      Para rutas más fiables, crea una cuenta gratis en <b>openrouteservice.org</b>, entra en el Dashboard y copia tu clave (API key) aquí.</p>
      <div class="routebar"><input name="orskey" placeholder="Clave de OpenRouteService" value="${k ? esc(k) : ''}" autocomplete="off"><button class="btn ghost" data-orssave>Guardar</button></div>
      ${saved ? '<p class="muted small">Guardado en este iPhone.</p>' : ''}</div>`;
  }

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
        paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'w'], 'line-opacity': 0.95 } });
      if (routes.length) draw();
    });
    window._mbMarker = marker;
  } catch { msg('No se pudo cargar el mapa. Las rutas se pueden generar igualmente.'); }

  function fc() {
    return { type: 'FeatureCollection', features: routes.map((r, i) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: r.coords.map(c => [c[0], c[1]]) },
      properties: { color: COLORS[i % 4], width: i === sel ? 6 : 3, op: i === sel ? 1 : 0.55 } })).sort((a, b) => a.properties.width - b.properties.width) };
  }
  // Tramos destacados de la ruta elegida: subidas y tramo llano para las series.
  function marks(r) {
    if (!r) return [];
    if (r.plan) { const many = r.plan.segs.filter(x => x.work).length > 6;
      return r.plan.segs.filter(x => !x.home && x.endKm > x.startKm).map(x => ({ ...x, op: 0.4, label: !x.work ? '' : x.repeats ? `Series ×${x.n}` : many ? (x.n === 1 ? `Series 1–${r.plan.segs.filter(y => y.work).length}` : '') : `${x.n}` })); }
    // Subidas: ↗1, ↗2… · donde van las series (puerto elegido o tramo llano), en verde y con la etiqueta "Series".
    const withSeries = session && need.min;
    const m = (r.climbs ?? []).map((c, i) => pref === 'climb' && c === r.climb && withSeries
      ? { ...c, color: '#36c28a', label: 'Series' } : { ...c, color: '#ff5a5a', label: `↗${i + 1}` });
    if (r.flat && pref === 'flat') m.push({ ...r.flat, color: '#36c28a', label: withSeries ? 'Series' : 'Llano' });
    return m;
  }
  function marksFc() {
    return { type: 'FeatureCollection', features: marks(routes[sel]).map(m => ({ type: 'Feature',
      geometry: { type: 'LineString', coordinates: routes[sel].coords.slice(m.from, m.to + 1).map(c => [c[0], c[1]]) }, properties: { color: m.color, w: m.work ? 9 : 6 } })) };
  }
  function updateMap() {
    if (!map?.getSource('routes')) return;
    map.getSource('routes').setData(fc()); map.getSource('marks').setData(marksFc());
    // Número de cada serie en el mapa, al empezarla.
    (window._mbSeries ?? []).forEach(m => m.remove());
    const r = routes[sel];
    const ws = (r?.plan?.segs ?? []).filter(x => x.work);
    window._mbSeries = (ws.length > 6 ? ws.slice(0, 1) : ws).map(x => {
      const el = document.createElement('div'); el.className = 'snum'; el.style.background = x.color; el.textContent = x.repeats ? `×${x.n}` : ws.length > 6 ? `1–${ws.length}` : x.n;
      return new maplibregl.Marker({ element: el }).setLngLat(r.coords[x.from].slice(0, 2)).addTo(map);
    });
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
    const climb = r.climb ?? best?.c ?? null;
    return { ...r, climbs, climb, climbMin: r.climbMin ?? (best ? Math.round(best.t) : 0),
      flat: r.flat ?? (pref === 'flat' ? detectFlats(r.coords)[0] ?? null : null),
      plan: r.plan ?? (spec ? placeSession(r.coords, spec, () => false, pref === 'climb' ? climb : null) : null) };
  }

  async function gen() {
    km = +document.querySelector('[name=km]').value || km;
    favMode = false;
    msg(pref === 'climb' ? 'Buscando puertos cerca y calculando rutas… puede tardar unos segundos.' : 'Calculando rutas… puede tardar unos segundos.');
    document.querySelector('.rlist').innerHTML = ''; document.querySelector('.rdetail').innerHTML = '';
    try {
      let tracks = [];
      try { msg('Leyendo tus salidas de Strava…'); tracks = (await syncTracks()) ?? []; } catch {}
      routes = await planRoutes(start, km, pref, need, tracks, msg, tracks.length ? rideStream : null);
      sel = 0;
      msg(pref === 'climb' && routes.some(r => r.partial) ? 'No hay un puerto tan largo como piden las series cerca: te enseño los que más se acercan. Termina cada serie en el llano de después.'
        : pref === 'flat' && routes.some(r => r.partial) ? 'No hay un llano tan largo como piden las series cerca: te enseño las rutas con el llano más largo (en verde). Enlaza las series dando la vuelta al final del tramo.'
        : routes.some(r => r.partial) ? 'Desde aquí no hay una ruta que salga enseguida de la ciudad: te enseño las que menos ciudad tienen (mira los km de ciudad de cada una).' : '');
      draw();
      if (routes.suggestKm > km) moreBtn(routes.suggestKm);
    } catch (err) { if (err.suggestKm > km) { msg(err.message); return moreBtn(err.suggestKm); }
      msg(err.message + (/No se pudo calcular|saturado/.test(err.message) && !(await store.get('orsKey')) ? ' Con una clave gratuita de OpenRouteService (⚙ Servicio de rutas) fallará mucho menos.' : '')); }
  }

  // Ofrece repetir con más km (los que hacen falta para salir de la ciudad y que la sesión caiga en buen terreno).
  function moreBtn(k) {
    const el = document.querySelector('.msg');
    el.insertAdjacentHTML('beforeend', ` <button class="btn ghost" data-more="${k}">Probar con ${k} km</button>`);
    el.querySelector('[data-more]').onclick = () => { document.querySelector('[name=km]').value = k; gen(); };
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
    const tag = x => x.own ? `Tu salida: ${esc(x.own)}` : x.via ? `${x.via.name ? esc(x.via.name) : x.via.mine ? 'Subida que conoces' : 'Puerto'}` : pref === 'flat' && x.flat ? `Llano ${n1(x.flat.km)} km` : x.fam > 0.6 ? 'Tus carreteras' : '';
    const sub = x => (x.climb && pref === 'climb' ? ` · subida de ${x.climbMin}′` : '') + (x.plan && spec.series && pref !== 'any' ? ` · series en ${pref === 'climb' ? 'subida' : 'llano'} ${Math.round(x.plan.fit * 100)} %` : '');
    document.querySelector('.rlist').innerHTML = favMode ? '' : routes.map((x, i) => `<button class="card session${i === sel ? ' sel' : ''}" data-r="${i}">
      <b><i class="dot" style="background:${COLORS[i % 4]}"></i>Ruta ${'ABCD'[i]}${tag(x) ? ` <span class="st ok">${tag(x)}</span>` : ''}</b>
      <span class="muted">${n1(x.km)} km · ${Math.round(x.up)} m+ · ~${hm(estMinutes(x.km, x.up))}${sub(x)}${x.cityKm >= 2 ? ` · ${Math.round(x.cityKm)} km de ciudad` : ''}${x.traffic >= 2 ? ` · ${Math.round(x.traffic)} km con tráfico` : ''}</span></button>`).join('');
    const ms = marks(r);
    document.querySelector('.rdetail').innerHTML = `<div class="card"><h2>${favMode ? '★ ' + esc(r.name) : `Perfil de la ruta ${'ABCD'[sel]}`}</h2>${profileChart(r.coords, ms)}
        ${favMode ? `<p class="muted small">${n1(r.km)} km · ${r.up} m+ · ~${hm(estMinutes(r.km, r.up))}</p>` : ''}</div>
      ${r.plan && !favMode ? sessionCard(r) : seriesHint(r)}
      ${r.climbs.length ? `<div class="card"><h2>Subidas</h2><table class="zones"><tbody>${r.climbs.map((c, i) => `
        <tr><td class="zid" style="color:${pref === 'climb' && c === r.climb && session && need.min ? '#36c28a' : '#ff5a5a'}">↗${i + 1}</td><td>km ${n1(c.startKm)}–${n1(c.endKm)}<br><span class="muted small">${climbTxt(c)}</span></td>
        <td class="num">~${Math.round(climbMinutes(c, need.watts, need.kg))}′</td></tr>`).join('')}</tbody></table>
        <p class="muted small">Tiempo estimado a ${need.watts} W${profile.ftpEstimated ? ' (FTP estimado)' : ''}.</p></div>` : ''}
      <button class="btn wide" data-gpx>Exportar GPX para el ciclocomputador</button>
      ${favMode ? '<button class="btn ghost wide" data-del>Borrar de favoritas</button>'
        : `<div class="routebar"><input name="favname" maxlength="60" placeholder="${esc(`${session ? WORKOUTS[session.id].name : 'Ruta'} ${r.km.toFixed(0)} km`)}"><button class="btn ghost" data-save>☆ Guardar</button></div>`}`;
    legend(r);
    updateMap();
    if (map?.getSource('routes')) {
      const lons = r.coords.map(c => c[0]), lats = r.coords.map(c => c[1]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 30 });
    }
  }

  // Leyenda de colores (zonas que aparecen en la ruta elegida).
  function legend(r) {
    const el = document.querySelector('.mlegend'); if (!el) return;
    const zs = [...new Set((r?.plan?.segs ?? []).filter(x => !x.home).map(x => x.zone))].sort();
    el.innerHTML = zs.map(z => `<span><i style="background:${ZONE_COLORS[z]}"></i>${ZNAMES[z]}</span>`).join('') + (zs.length ? '<span class="muted">· nº = serie</span>' : '');
  }
  // La sesión tramo a tramo sobre la ruta.
  function sessionCard(r) {
    const p = r.plan, segs = p.segs.filter(x => !x.home && (x.endKm - x.startKm > 0.05 || x.work));
    const works = segs.filter(x => x.work);
    const dur = m => m < 1 ? `${Math.round(m * 60)}″` : hm(Math.round(m));
    const row = (x, label, min, tgt) => `<tr><td class="zid"><i class="dot" style="background:${x.color}"></i></td><td>km ${n1(x.startKm)}–${n1(x.endKm)}<br><span class="muted small">${label}</span></td><td class="num">${dur(min)}<br><span class="muted small">${tgt}</span></td></tr>`;
    let rows = '';
    if (works.length > 6) {
      const a = segs.indexOf(works[0]), b = segs.indexOf(works.at(-1)), on = works[0].b, off = segs[a + 1]?.b;
      rows = segs.slice(0, a).map(x => row(x, esc(x.b.label), x.b.min ?? x.min, target(x.b, profile))).join('')
        + row({ ...works[0], endKm: works.at(-1).endKm }, `Series 1–${works.length}: ${dur(on.min)} a ${target(on, profile)}${off && !off.work ? ` / ${dur(off.min)} suave` : ''}`, segs.slice(a, b + 1).reduce((s, x) => s + (x.b.min ?? 0), 0), '')
        + segs.slice(b + 1).map(x => row(x, esc(x.b.label), x.b.min ?? x.min, target(x.b, profile))).join('');
    } else rows = segs.map(x => row(x, `${x.work && !x.repeats ? `<b>Serie ${x.n}</b> · ` : ''}${esc(x.b.label)}`, x.repeats ? x.min : x.b.min ?? x.min, target(x.b, profile))).join('');
    const notes = [];
    if (p.approach >= 2) notes.push(`Alarga el calentamiento unos ${Math.round(p.approach)}′ rodando suave para llegar ${pref === 'climb' ? 'al pie del puerto' : 'al llano'} antes de empezar las series.`);
    if (works[0]?.repeats) notes.push(`Haz cada serie subiendo a ritmo y baja recuperando; la subida dura unos ${Math.round(works[0].upMin)}′.`);
    if (spec.series && p.fit < 0.75) notes.push(`Solo el ${Math.round(p.fit * 100)} % de las series cae en ${pref === 'climb' ? 'subida' : 'llano y fuera de la ciudad'}: si puedes, elige otra ruta.`);
    if (p.short > 2) notes.push(`La ruta se queda corta para la sesión: faltan unos ${p.short}′ (alárgala o sube los km).`);
    if (p.homeKm > 2) notes.push(`Al terminar la sesión te quedan ${n1(p.homeKm)} km de vuelta suave a casa.`);
    return `<div class="card"><h2>Tu sesión en esta ruta</h2><table class="zones"><tbody>${rows}</tbody></table>
      ${notes.map(t => `<p class="small">${t}</p>`).join('')}</div>`;
  }

  // Dónde hacer las series en la ruta elegida.
  function seriesHint(r) {
    if (!session || !need.min || favMode) return '';
    const reps = need.n > 1 ? `las ${need.n} series de ${hm(need.min)}` : `la serie de ${hm(need.min)}`;
    if (pref === 'climb' && r.climb) {
      const i = r.climbs.indexOf(r.climb), t = climbMinutes(r.climb, need.watts, need.kg);
      const kmSerie = need.min / 60 * speedAt(need.watts, r.climb.avg, need.kg);
      return `<div class="card hint"><h2>Dónde hacer las series</h2><p>Haz ${reps} en la <b>subida ↗${i + 1}</b> (marcada en verde como "Series") (km ${n1(r.climb.startKm)}): ${climbTxt(r.climb).replace(/\.$/, "")}.
        ${t >= need.min * 1.6 ? `Cada serie cubre unos ${n1(kmSerie)} km de subida.` : ''} ${need.n > 1 ? 'Baja recuperando y repite.' : ''}
        ${t < need.min ? `Es algo corta (~${Math.round(t)}′): termina cada serie en el llano de después.` : ''}</p></div>`;
    }
    if (pref === 'flat' && r.flat) {
      const t = r.flat.km / speedAt(need.watts, 0, need.kg) * 60;
      return `<div class="card hint"><h2>Dónde hacer las series</h2><p>Haz ${reps} en el <b>tramo llano</b> (marcado en verde como "Series") del km ${n1(r.flat.startKm)} al ${n1(r.flat.endKm)}
        (${n1(r.flat.km)} km, unos ${Math.round(t)}′ a ritmo de serie).${t < need.min ? ' No llega a una serie entera: enlázala con el tramo siguiente.' : ''}</p></div>`;
    }
    if (pref === 'flat') return `<div class="card hint"><h2>Dónde hacer las series</h2><p>Esta ruta no tiene ningún tramo llano de al menos 2 km seguidos${r.up / r.km > 12 ? ' y tiene mucha subida' : ''}: para estas series es mejor otra de las propuestas.</p></div>`;
    if (pref === 'climb') return `<div class="card hint"><h2>Dónde hacer las series</h2><p>Esta ruta no tiene una subida lo bastante larga para las series: mejor otra de las propuestas.</p></div>`;
    return '';
  }
}

const ZNAMES = ['Muy suave', 'Resistencia', 'Tempo', 'Umbral', 'VO2max', 'Anaeróbico', 'Sprint'];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
