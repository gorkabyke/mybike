// Lectura de actividades (.FIT / .GPX) y cálculo de métricas: TSS, NP, IF, zonas, curva de potencia.

// ---------- FIT ----------
const FIT_EPOCH = 631065600; // 1989-12-31 en segundos Unix

export function parseFIT(buf) {
  const b = new Uint8Array(buf), dv = new DataView(buf);
  const hs = b[0], end = hs + dv.getUint32(4, true);
  const defs = {}, recs = [];
  let p = hs, lastTs = 0, sport = null;
  const rd = (off, size, le, base) => {
    if (size === 1) { const v = b[off]; return v === 0xFF ? null : v; }
    if (size === 2) { const v = dv.getUint16(off, le); return v === 0xFFFF ? null : v; }
    if (size === 4) { const v = dv.getUint32(off, le); return v === 0xFFFFFFFF ? null : v; }
    return null;
  };
  while (p < end) {
    const h = b[p++];
    if (h & 0x80) {                                           // cabecera de tiempo comprimido
      const d = defs[(h >> 5) & 3], off = h & 0x1F;
      lastTs = (lastTs & ~0x1F) + off + (off < (lastTs & 0x1F) ? 0x20 : 0);
      p = readData(d, p, lastTs);
    } else if (h & 0x40) {                                    // definición
      const le = b[p + 1] === 0, glob = dv.getUint16(p + 2, le), nf = b[p + 4];
      let q = p + 5; const fields = [];
      for (let i = 0; i < nf; i++, q += 3) fields.push([b[q], b[q + 1]]);
      let dev = 0;
      if (h & 0x20) { const nd = b[q++]; for (let i = 0; i < nd; i++, q += 3) dev += b[q + 1]; }
      defs[h & 0x0F] = { le, glob, fields, size: fields.reduce((s, f) => s + f[1], 0) + dev };
      p = q;
    } else p = readData(defs[h & 0x0F], p, null);
  }
  function readData(d, p0, ts) {
    if (!d) throw new Error('Archivo FIT no válido.');
    if (d.glob === 20 || d.glob === 12 || d.glob === 18) {
      let q = p0; const r = {};
      for (const [num, size] of d.fields) { r[num] = rd(q, size, d.le); q += size; }
      if (d.glob === 20) {
        const t = r[253] ?? ts; if (r[253] != null) lastTs = r[253];
        if (t != null) recs.push({ t: t + FIT_EPOCH, w: r[7], hr: r[3], dist: r[5] != null ? r[5] / 100 : null,
          alt: r[78] != null ? r[78] / 5 - 500 : r[2] != null ? r[2] / 5 - 500 : null });
      } else if (r[253] != null) lastTs = r[253];
      if ((d.glob === 12 || d.glob === 18) && r[5] != null) sport = r[5];
    } else if (d.fields.some(f => f[0] === 253)) {
      const off = d.fields.slice(0, d.fields.findIndex(f => f[0] === 253)).reduce((s, f) => s + f[1], 0);
      const v = rd(p0 + off, 4, d.le); if (v != null) lastTs = v;
    }
    return p0 + d.size;
  }
  return { recs, sport };
}

// ---------- GPX ----------
export function parseGPX(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const pts = [...doc.getElementsByTagNameNS('*', 'trkpt')];
  if (!pts.length) throw new Error('El GPX no tiene puntos de recorrido.');
  let dist = 0, prev = null;
  const recs = pts.map(pt => {
    const lat = +pt.getAttribute('lat'), lon = +pt.getAttribute('lon');
    const ch = n => [...pt.getElementsByTagNameNS('*', n)][0]?.textContent;
    if (prev) dist += hav(prev, [lat, lon]);
    prev = [lat, lon];
    const w = ch('power') ?? ch('PowerInWatts');
    return { t: Date.parse(ch('time')) / 1000, alt: ch('ele') != null ? +ch('ele') : null, hr: ch('hr') != null ? +ch('hr') : null, w: w != null ? +w : null, dist };
  }).filter(r => !isNaN(r.t));
  return { recs };
}
function hav([a, b], [c, d]) {
  const R = 6371000, r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

// ---------- Métricas ----------
const RPE_IF = [0.5, 0.55, 0.6, 0.65, 0.72, 0.8, 0.88, 0.95, 1.02, 1.1];
export const POWER_BESTS = [[5, '5 s'], [60, '1 min'], [300, '5 min'], [1200, '20 min'], [3600, '60 min']];

// Serie a 1 Hz sin pausas (huecos > 10 s se eliminan; huecos cortos se rellenan).
function resample(recs) {
  const s = [];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i], gap = i ? r.t - recs[i - 1].t : 1;
    if (gap <= 0) continue;
    const n = gap > 10 ? 1 : gap;
    for (let k = 0; k < n; k++) s.push(r);
  }
  return s;
}
function rolling(arr, win) {
  const out = []; let sum = 0;
  for (let i = 0; i < arr.length; i++) { sum += arr[i]; if (i >= win) sum -= arr[i - win]; if (i >= win - 1) out.push(sum / win); }
  return out;
}

export function analyse(recs, profile) {
  if (recs.length < 30) throw new Error('La actividad es demasiado corta o está vacía.');
  recs.sort((x, y) => x.t - y.t);
  const s = resample(recs);
  const secs = s.length, min = Math.round(secs / 60);
  const pw = s.map(r => r.w ?? 0), hasP = s.some(r => r.w > 0);
  const hrs = s.map(r => r.hr).filter(Boolean), hasHR = hrs.length > secs * 0.5;
  const out = { min, start: new Date(recs[0].t * 1000).toISOString() };

  const lastDist = [...recs].reverse().find(r => r.dist != null)?.dist;
  if (lastDist) out.distKm = +(lastDist / 1000).toFixed(1);
  const alts = recs.map(r => r.alt).filter(a => a != null);
  if (alts.length > 10) {
    const sm = rolling(alts, 5); let gain = 0;
    for (let i = 1; i < sm.length; i++) if (sm[i] > sm[i - 1]) gain += sm[i] - sm[i - 1];
    out.elev = Math.round(gain);
  }
  if (hasHR) { out.avgHr = Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length); out.maxHr = Math.max(...hrs); }

  if (hasP) {
    out.avgW = Math.round(pw.reduce((a, b) => a + b, 0) / secs);
    const r30 = rolling(pw, 30);
    out.np = Math.round((r30.reduce((a, b) => a + b ** 4, 0) / r30.length) ** 0.25);
    out.bests = Object.fromEntries(POWER_BESTS.filter(([d]) => d <= secs).map(([d]) => [d, Math.round(Math.max(...rolling(pw, d)))]));
  }
  // Carga: potencia > pulso > (se completa luego con RPE).
  if (hasP && profile.ftp) {
    out.IF = +(out.np / profile.ftp).toFixed(2); out.tss = Math.round(secs * out.np * out.IF / (profile.ftp * 36)); out.loadBy = 'potencia';
    out.zones = zoneTime(pw, profile.powerZones);
  } else if (hasHR && profile.hrMax) {
    const rest = profile.hrRest || 60, lthr = 0.9 * profile.hrMax;
    out.IF = +Math.max(0.4, (out.avgHr - rest) / (lthr - rest)).toFixed(2); out.tss = Math.round(secs / 3600 * out.IF ** 2 * 100); out.loadBy = 'pulso';
    out.zones = zoneTime(s.map(r => r.hr ?? 0), profile.hrZones);
  }
  return out;
}

function zoneTime(vals, zones) {
  if (!zones?.length) return null;
  const t = zones.map(() => 0);
  for (const v of vals) { if (!v) continue; let z = zones.findIndex(zn => v <= (zn.max ?? Infinity)); if (z < 0) z = zones.length - 1; t[z]++; }
  return t.map(x => Math.round(x / 60));
}

export const rpeTSS = (min, rpe) => Math.round(min / 60 * RPE_IF[rpe - 1] ** 2 * 100);

// Forma (CTL, 42 días), fatiga (ATL, 7 días) y frescura (TSB) día a día.
export function loadSeries(activities, days = 120) {
  const byDay = {};
  for (const a of activities) byDay[a.date] = (byDay[a.date] ?? 0) + (a.tss ?? 0);
  const todayK = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const first = [...activities.map(a => a.date), todayK].sort()[0];
  const t0 = Math.min(Date.parse(first + 'T00:00:00Z'), Date.parse(todayK + 'T00:00:00Z') - days * 864e5);
  let ctl = 0, atl = 0; const out = [];
  for (let t = t0; t <= Date.parse(todayK + 'T00:00:00Z'); t += 864e5) {
    const k = new Date(t).toISOString().slice(0, 10), tss = byDay[k] ?? 0, tsb = ctl - atl;
    ctl += (tss - ctl) / 42; atl += (tss - atl) / 7;
    out.push({ date: k, tss, ctl: +ctl.toFixed(1), atl: +atl.toFixed(1), tsb: +tsb.toFixed(1) });
  }
  return out.slice(-days);
}
