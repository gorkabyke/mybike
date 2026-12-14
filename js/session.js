// La sesión sobre la ruta: qué pide cada entreno a la ruta (km, desnivel, terreno) y dónde cae cada bloque
// (calentamiento, series, recuperaciones, vuelta a la calma) al rodarla. Sin dependencias del navegador.
import { resample, speedAt } from './climbs.js';
import { WORKOUTS, buildSession, zoneOf, ZONE_COLORS } from './workouts.js';

const REAL = 0.85, VMAX = 45;            // el modelo físico va rápido: semáforos, curvas, viento… y bajadas con prudencia
const WORK = 80;                          // % FTP a partir del cual un bloque es "trabajo"
// Desnivel máximo (m por km) que admite cada tipo de entreno.
const MAX_UP = { rec: 6, end: 14, tempo: 9, thr: 8, hi: 9, test: 8, event: 25 };

const vCache = new Map();
export function speed(watts, grade, kg) {
  const g = Math.max(-8, Math.min(15, Math.round(grade * 2) / 2)), w = Math.round(watts / 5) * 5, k = `${w}|${g}|${Math.round(kg)}`;
  if (!vCache.has(k)) vCache.set(k, Math.min(VMAX, speedAt(w, g, kg) * REAL));
  return vCache.get(k);
}
const pctOf = b => (b.pct + (b.to ?? b.pct)) / 2;

// Lo que el entreno pide a la ruta.
export function sessionSpec(session, profile) {
  const kg = (+profile.answers?.weight || 72) + 9, ftp = profile.ftp || 200;
  if (!session) return null;
  const w = WORKOUTS[session.id];
  const blocks = buildSession(session.id, session.min).map(b => ({ ...b, watts: Math.round(ftp * pctOf(b) / 100) }));
  const pref = w.climb ? 'climb' : ['thr', 'hi', 'test', 'tempo'].includes(w.kind) ? 'flat' : 'any';
  const wi = blocks.map((b, i) => b.pct >= WORK ? i : -1).filter(i => i >= 0);
  const workStart = wi.length ? blocks.slice(0, wi[0]).reduce((s, b) => s + b.min, 0) : 0;
  const workMin = wi.length ? blocks.slice(wi[0], wi.at(-1) + 1).reduce((s, b) => s + b.min, 0) : 0;
  const min = blocks.reduce((s, b) => s + b.min, 0);
  const flatKm = blocks.reduce((s, b) => s + b.min / 60 * speed(b.watts, 0, kg), 0);
  return { id: session.id, kind: w.kind, pref, blocks, kg, ftp, min, flatKm, workStart, workMin,
    maxUp: w.climb ? 30 : MAX_UP[w.kind] ?? 14, series: wi.length };
}

// Coloca los bloques a lo largo de la ruta. Si la sesión tiene trabajo, alarga la aproximación (Z2 después del
// calentamiento) lo que haga falta para que las series caigan en el terreno bueno: llano sin ciudad, o subida.
// bad(p): punto donde no conviene hacer series (ciudad). Devuelve los tramos y cuánto encaja (fit 0–1).
export function placeSession(coords, spec, bad = () => false, climb = null) {
  const { km, e, idx, total } = resample(coords, 3), n = km.length;
  const grade = km.map((_, k) => { const a = Math.max(0, k - 2), b = Math.min(n - 1, k + 2); return km[b] > km[a] ? (e[b] - e[a]) / ((km[b] - km[a]) * 10) : 0; });
  const cityK = km.map((_, k) => bad(coords[idx[k]]));
  const good = k => !cityK[k] && (spec.pref === 'climb' ? grade[k] >= 2.5 : spec.pref === 'flat' ? Math.abs(grade[k]) <= 3 : true);
  const step = (w, k) => (km[k + 1] - km[k]) / speed(w, grade[k], spec.kg) * 60;   // minutos para cruzar la muestra k
  const firstWork = spec.blocks.findIndex(b => b.pct >= WORK);

  const ride = delta => {
    // La aproximación sale del rodaje suave de después de las series (si lo hay): la sesión dura lo mismo.
    const lastWork = spec.blocks.findLastIndex(x => x.pct >= WORK);
    const tail = spec.blocks.slice(lastWork + 1).map(x => ({ ...x })), filler = tail.find(x => x.pct < WORK && !x.to);
    if (filler && delta > 0) filler.min = Math.max(0, filler.min - delta);
    const bl = firstWork > 0 && delta > 0
      ? [...spec.blocks.slice(0, firstWork), { min: delta, pct: 65, watts: Math.round(spec.ftp * 0.65), label: 'Aproximación (suave)', approach: true }, ...spec.blocks.slice(firstWork, lastWork + 1), ...tail.filter(x => x.min > 0)]
      : spec.blocks;
    const segs = []; let k = 0, workOk = 0, work = 0, serie = 0;
    for (const b of bl) {
      const k0 = k; let t = 0;
      while (k < n - 1 && t < b.min) { const dt = step(b.watts, k); if (b.pct >= WORK) { work += dt; if (good(k)) workOk += dt; } t += dt; k++; }
      const isWork = b.pct >= WORK && b.min >= 0.25;
      if (isWork && !(segs.at(-1)?.work)) serie++;
      segs.push({ b, k0, k1: k, min: t, work: isWork, n: isWork ? serie : 0, left: b.min - t });
      if (k >= n - 1 && t < b.min - 0.5) break;
    }
    const doneMin = bl.reduce((s, b) => s + b.min, 0) - segs.reduce((s, x) => s + Math.max(0, x.left), 0);
    const short = bl.reduce((s, b) => s + b.min, 0) - doneMin;
    if (k < n - 1) segs.push({ b: { label: 'Vuelta a casa (suave)', pct: 55 }, k0: k, k1: n - 1, min: 0, home: true });
    return { segs, fit: work ? workOk / work : 1, short, delta };
  };

  let best = ride(0);
  // Series de subida: se repiten en el mismo puerto (subir a ritmo, bajar recuperando) y luego se sigue la ruta.
  if (spec.pref === 'climb' && climb && firstWork >= 0) {
    const c0 = Math.max(0, idx.findIndex(i => i >= climb.from)), c1 = Math.max(c0, idx.findIndex(i => i >= climb.to - 1));
    const lastWork = spec.blocks.findLastIndex(b => b.pct >= WORK), segs = []; let k = 0;
    const warm = spec.blocks.slice(0, firstWork), wMin = warm.reduce((s, b) => s + b.min, 0);
    let t = 0; while (k < c0) { t += step(spec.ftp * 0.65, k); k++; }
    // Calentamiento (y aproximación si el puerto está más lejos) hasta el pie del puerto.
    let kk = 0;
    for (const b of warm) { const k0 = kk; let tb = 0; while (kk < c0 && tb < b.min) { tb += step(b.watts, kk); kk++; } segs.push({ b, k0, k1: kk, min: tb }); }
    if (kk < c0) segs.push({ b: { label: 'Aproximación (suave)', pct: 65, approach: true }, k0: kk, k1: c0, min: t - wMin });
    const group = spec.blocks.slice(firstWork, lastWork + 1), gw = group.filter(b => b.pct >= WORK);
    const upMin = (c1 - c0) && Array.from({ length: c1 - c0 }, (_, j) => step(gw[0].watts, c0 + j)).reduce((a, b) => a + b, 0);
    segs.push({ b: { ...gw[0], label: `Series en la subida: ${gw.length} × ${gw[0].min}′` }, k0: c0, k1: c1, min: group.reduce((s, b) => s + b.min, 0), work: true, n: gw.length, repeats: true, upMin });
    k = c1; let short = 0;
    for (const b of spec.blocks.slice(lastWork + 1)) { const k0 = k; let tb = 0; while (k < n - 1 && tb < b.min) { tb += step(b.watts, k); k++; } segs.push({ b, k0, k1: k, min: tb }); short += Math.max(0, b.min - tb); }
    if (k < n - 1) segs.push({ b: { label: 'Vuelta a casa (suave)', pct: 55 }, k0: k, k1: n - 1, min: 0, home: true });
    best = { segs, fit: Math.min(1, upMin / gw[0].min), short, delta: Math.max(0, t - wMin) };
  } else if (firstWork > 0 && spec.pref !== 'any') {
    const routeMin = km.reduce((s, _, k) => k < n - 1 ? s + step(spec.ftp * 0.65, k) : s, 0);
    for (let d = 2; d <= Math.max(0, routeMin - spec.min); d += 2) {
      const r = ride(d);
      if (r.fit > best.fit + 0.05 && r.short <= best.short + 1) best = r;
    }
  }
  const segs = best.segs.map(s => {
    const z = s.home ? 0 : zoneOf(Math.max(s.b.pct, s.b.to ?? 0));
    return { ...s, zone: z, color: ZONE_COLORS[z], from: idx[s.k0], to: Math.min(coords.length - 1, idx[s.k1] + 1),
      startKm: km[s.k0], endKm: km[s.k1] };
  });
  // Llanos de verdad o puerto durante las series (y sin ciudad).
  return { segs, fit: +best.fit.toFixed(2), approach: best.delta, short: Math.round(best.short), totalKm: total,
    homeKm: segs.at(-1)?.home ? total - segs.at(-1).startKm : 0 };
}
