// Análisis del terreno de una ruta: puertos, tramos llanos y velocidad estimada. Sin dependencias.
// coords: [[lon, lat, ele], ...] (como las devuelve BRouter).

const R = 6371, rad = d => d * Math.PI / 180;
export function hav([a, b], [c, d]) {
  const x = Math.sin(rad(d - b) / 2) ** 2 + Math.cos(rad(b)) * Math.cos(rad(d)) * Math.sin(rad(c - a) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

const STEP = 0.05;   // km entre muestras

// Remuestrea la altitud cada 50 m y la suaviza (ventana de 250 m) para quitar el ruido del modelo de relieve.
export function resample(coords, half = 2) {
  const d = [0];
  for (let i = 1; i < coords.length; i++) d.push(d[i - 1] + hav(coords[i - 1], coords[i]));
  const total = d.at(-1), n = Math.max(2, Math.floor(total / STEP) + 1), km = [], e = [], idx = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const x = Math.min(k * STEP, total);
    while (j < d.length - 2 && d[j + 1] < x) j++;
    const t = d[j + 1] > d[j] ? (x - d[j]) / (d[j + 1] - d[j]) : 0;
    km.push(x); e.push((coords[j][2] ?? 0) * (1 - t) + (coords[j + 1]?.[2] ?? coords[j][2] ?? 0) * t); idx.push(j);
  }
  const s = e.map((_, k) => { let a = 0, c = 0; for (let q = k - half; q <= k + half; q++) if (q >= 0 && q < n) { a += e[q]; c++; } return a / c; });
  return { km, e: s, idx, total };
}

// Categoría estilo Strava: puntos = longitud (m) × pendiente media (%).
export function category(m, avg) {
  const p = m * avg;
  return p >= 80000 ? 'HC' : p >= 64000 ? '1ª' : p >= 32000 ? '2ª' : p >= 16000 ? '3ª' : p >= 8000 ? '4ª' : null;
}

// Subidas: tramos de ascenso continuo (se ignoran descansos de menos de 20 m de bajada).
export function detectClimbs(coords, { minGain = 40, minKm = 0.6, minAvg = 3, smooth = 2 } = {}) {
  const { km, e, idx } = resample(coords, smooth), n = e.length, H = 20, out = [];
  // Extremos alternos (mínimo, máximo, mínimo...) con histéresis de H metros.
  const ext = [];
  let dir = 0, cur = 0, lo = 0, hi = 0;
  for (let k = 1; k < n; k++) {
    if (dir === 0) {
      if (e[k] < e[lo]) lo = k; if (e[k] > e[hi]) hi = k;
      if (e[k] - e[lo] > H) { ext.push({ i: lo, t: 'min' }); dir = 1; cur = k; }
      else if (e[hi] - e[k] > H) { ext.push({ i: hi, t: 'max' }); dir = -1; cur = k; }
    } else if (dir > 0) {
      if (e[k] >= e[cur]) cur = k; else if (e[cur] - e[k] > H) { ext.push({ i: cur, t: 'max' }); dir = -1; cur = k; }
    } else if (e[k] <= e[cur]) cur = k; else if (e[k] - e[cur] > H) { ext.push({ i: cur, t: 'min' }); dir = 1; cur = k; }
  }
  if (dir > 0) ext.push({ i: cur, t: 'max' });
  for (let q = 0; q < ext.length - 1; q++) {
    if (ext[q].t !== 'min' || ext[q + 1].t !== 'max') continue;
    let a = ext[q].i, b = ext[q + 1].i;
    // Recorta la aproximación llana al principio y el final.
    const g = (i, j) => (e[j] - e[i]) / ((km[j] - km[i]) * 10);
    while (b - a > 4 && g(a, a + 4) < 2) a++;
    while (b - a > 4 && g(b - 4, b) < 2) b--;
    const len = km[b] - km[a], gain = e[b] - e[a], avg = gain / (len * 10);
    if (gain < minGain || len < minKm || avg < minAvg) continue;
    let max = 0;
    for (let k = a; k + 4 <= b; k++) max = Math.max(max, g(k, k + 4));
    out.push({ startKm: +km[a].toFixed(2), endKm: +km[b].toFixed(2), km: +len.toFixed(2), gain: Math.round(gain),
      avg: +avg.toFixed(1), max: +max.toFixed(1), top: Math.round(e[b]), cat: category(len * 1000, avg), from: idx[a], to: idx[b] + 1 });
  }
  return out;
}

// Tramos llanos continuos (pendiente < 2 % en cada tramo de 200 m) de al menos minKm.
export function detectFlats(coords, { minKm = 2, maxGrade = 2, smooth = 2 } = {}) {
  const { km, e, idx } = resample(coords, smooth), n = e.length, out = [];
  let a = 0;
  const flat = k => k + 4 < n && Math.abs(e[k + 4] - e[k]) / ((km[k + 4] - km[k]) * 10) < maxGrade;
  for (let k = 0; k <= n; k++) {
    if (k < n && flat(k)) continue;
    const b = Math.min(n - 1, k + 3);
    if (km[b] - km[a] >= minKm) {
      let up = 0; for (let q = a + 1; q <= b; q++) up += Math.max(0, e[q] - e[q - 1]);
      out.push({ startKm: +km[a].toFixed(2), endKm: +km[b].toFixed(2), km: +(km[b] - km[a]).toFixed(2), up: Math.round(up), from: idx[a], to: idx[b] + 1 });
    }
    a = k + 1;
  }
  return out.sort((x, y) => y.km - x.km);
}

// Velocidad (km/h) a una potencia dada en una pendiente (%): modelo físico simple.
export function speedAt(watts, grade, kg = 80) {
  const g = 9.81, crr = 0.005, cda = 0.32, rho = 1.2, eff = 0.97, s = grade / 100;
  const P = v => (kg * g * (s + crr) * v + 0.5 * cda * rho * v ** 3) / eff;
  let lo = 0.5, hi = 25;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; P(m) > watts ? hi = m : lo = m; }
  return lo * 3.6;
}

// Minutos que se tarda en una subida a una potencia dada.
export const climbMinutes = (c, watts, kg) => c.km / speedAt(watts, c.avg, kg) * 60;

// Invierte el sentido de una ruta (mismas carreteras, otro lado del puerto).
export const reverse = r => ({ ...r, coords: [...r.coords].reverse() });
