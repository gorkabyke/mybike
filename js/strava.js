// Conexión con Strava (OAuth) y sincronización de actividades.
// El Client ID y el Client Secret los introduce el usuario y se guardan solo en su dispositivo.
import * as store from './store.js';
import { analyse } from './analysis.js';

const API = 'https://www.strava.com/api/v3';
export const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
const RIDES = /Ride|Cycl|Velomobile|Handcycle/i;

export const getConf = async () => (await store.get('strava')) ?? {};
const setConf = async patch => store.set('strava', { ...(await getConf()), ...patch });

export async function authorizeURL() {
  const c = await getConf();
  const p = new URLSearchParams({ client_id: c.clientId, response_type: 'code', redirect_uri: REDIRECT,
    approval_prompt: 'auto', scope: 'read,activity:read_all', state: 'mybike' });
  return `https://www.strava.com/oauth/mobile/authorize?${p}`;
}

async function tokenRequest(params) {
  const c = await getConf();
  const r = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: c.clientId, client_secret: c.clientSecret, ...params })
  });
  if (!r.ok) throw new Error(r.status === 400 || r.status === 401 ? 'Strava ha rechazado los datos: revisa el Client ID, el Client Secret o vuelve a autorizar.' : `Error de Strava (${r.status}).`);
  const j = await r.json();
  await setConf({ access: j.access_token, refresh: j.refresh_token, expires: j.expires_at, athlete: j.athlete?.firstname ?? (await getConf()).athlete });
}

export const exchangeCode = code => tokenRequest({ code, grant_type: 'authorization_code' });

async function token() {
  const c = await getConf();
  if (!c.refresh) throw new Error('Strava no está conectado.');
  if (!c.access || c.expires < Date.now() / 1000 + 120) await tokenRequest({ refresh_token: c.refresh, grant_type: 'refresh_token' });
  return (await getConf()).access;
}

async function get(path) {
  const r = await fetch(API + path, { headers: { Authorization: `Bearer ${await token()}` } });
  if (r.status === 429) throw new Error('Strava limita las peticiones: prueba de nuevo en 15 minutos.');
  if (!r.ok) throw new Error(`Error de Strava (${r.status}).`);
  return r.json();
}

// Trae las salidas en bici nuevas (por defecto, últimos 60 días) y las analiza con sus datos segundo a segundo.
export async function sync(profile, onProgress = () => {}) {
  const c = await getConf();
  const acts = (await store.get('activities')) ?? [];
  const known = new Set(acts.filter(a => a.stravaId).map(a => a.stravaId));
  const after = c.lastActivity ?? Math.floor(Date.now() / 1000 - 60 * 864e2);
  const list = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await get(`/athlete/activities?after=${after}&per_page=50&page=${page}`);
    list.push(...batch);
    if (batch.length < 50) break;
  }
  const rides = list.filter(a => RIDES.test(a.sport_type ?? a.type) && !known.has(a.id)).slice(0, 40);
  let added = 0, last = after;
  for (const [i, s] of rides.entries()) {
    onProgress(i + 1, rides.length);
    const act = {
      id: 'st' + s.id, stravaId: s.id, source: 'strava', name: s.name, date: s.start_date_local.slice(0, 10),
      min: Math.round(s.moving_time / 60), distKm: +(s.distance / 1000).toFixed(1), elev: Math.round(s.total_elevation_gain),
      avgW: s.device_watts || s.average_watts ? Math.round(s.average_watts) : null, avgHr: s.average_heartrate ? Math.round(s.average_heartrate) : null,
      maxHr: s.max_heartrate ?? null, rpe: s.perceived_exertion ?? null, poly: s.map?.summary_polyline || null
    };
    try {   // Datos segundo a segundo: potencia normalizada, zonas, curva de potencia y carga.
      const st = await get(`/activities/${s.id}/streams?keys=time,watts,heartrate,altitude,distance&key_by_type=true`);
      const t0 = Date.parse(s.start_date) / 1000;
      const recs = (st.time?.data ?? []).map((t, k) => ({ t: t0 + t, w: st.watts?.data[k] ?? null, hr: st.heartrate?.data[k] ?? null,
        alt: st.altitude?.data[k] ?? null, dist: st.distance?.data[k] ?? null }));
      const m = analyse(recs, profile);
      Object.assign(act, { np: m.np ?? null, IF: m.IF ?? null, tss: m.tss ?? null, loadBy: m.loadBy, zones: m.zones ?? null, bests: m.bests ?? null });
    } catch { /* sin datos detallados: se usa el resumen */ }
    if (act.tss == null) {
      const IF = act.rpe ? [0.5, 0.55, 0.6, 0.65, 0.72, 0.8, 0.88, 0.95, 1.02, 1.1][act.rpe - 1] : 0.7;
      act.tss = Math.round(act.min / 60 * IF * IF * 100); act.loadBy = act.rpe ? 'sensaciones' : 'estimación';
    }
    acts.push(act); added++;
    last = Math.max(last, Math.floor(Date.parse(s.start_date) / 1000));
  }
  acts.sort((a, b) => b.date.localeCompare(a.date));
  await store.set('activities', acts);
  await setConf({ lastSync: new Date().toISOString(), lastActivity: last });
  return added;
}

// Recorridos de tus salidas (hasta 1000, solo el trazado resumido) para que las rutas usen tus carreteras.
// Se guardan en el móvil y se refrescan como mucho una vez al día.
export async function syncTracks(force = false) {
  const c = await getConf();
  const saved = await store.get('rideTracks');
  if (!c.refresh) return saved?.list ?? null;
  if (!force && saved && Date.now() - Date.parse(saved.updated) < 864e5) return saved.list;
  const list = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await get(`/athlete/activities?per_page=200&page=${page}`);
    for (const s of batch) {
      if (!RIDES.test(s.sport_type ?? s.type) || /Virtual/i.test(s.sport_type ?? s.type) || s.trainer || !s.map?.summary_polyline) continue;
      list.push({ id: s.id, name: s.name, date: s.start_date_local.slice(0, 10), km: +(s.distance / 1000).toFixed(1), elev: Math.round(s.total_elevation_gain), poly: s.map.summary_polyline });
    }
    if (batch.length < 200) break;
  }
  await store.set('rideTracks', { updated: new Date().toISOString(), list });
  return list;
}

// Recorrido y altitud reales de una salida (para proponerla como ruta). Se guardan las últimas 30.
export async function rideStream(id) {
  const cache = (await store.get('rideStreams')) ?? {};
  if (cache[id]) return cache[id];
  const st = await get(`/activities/${id}/streams?keys=latlng,altitude&key_by_type=true`);
  const ll = st.latlng?.data ?? [], alt = st.altitude?.data ?? [], step = Math.max(1, Math.floor(ll.length / 2500));
  const coords = ll.filter((_, i) => i % step === 0).map(([lat, lon], k) => [+lon.toFixed(5), +lat.toFixed(5), Math.round(alt[k * step] ?? 0)]);
  const keys = Object.keys(cache); if (keys.length >= 30) delete cache[keys[0]];
  cache[id] = coords; await store.set('rideStreams', cache);
  return coords;
}

export async function disconnect() {
  const c = await getConf();
  await store.set('strava', { clientId: c.clientId, clientSecret: c.clientSecret });
}
