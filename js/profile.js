// Convierte las respuestas del onboarding en el perfil del ciclista.

const WKG_BY_YEARS = { '<1': 2.0, '1-3': 2.5, '3-5': 3.0, '5+': 3.3 };

// Zonas de potencia (modelo Coggan), en % del FTP.
const POWER_ZONES = [
  ['Z1', 'Recuperación', 0, 0.55], ['Z2', 'Resistencia', 0.56, 0.75],
  ['Z3', 'Tempo', 0.76, 0.90], ['Z4', 'Umbral', 0.91, 1.05],
  ['Z5', 'VO2max', 1.06, 1.20], ['Z6', 'Anaeróbica', 1.21, 1.50],
  ['Z7', 'Neuromuscular', 1.51, null]
];

// Zonas de frecuencia cardíaca, en % de la FC máxima.
const HR_ZONES = [
  ['Z1', 'Recuperación', 0.50, 0.60], ['Z2', 'Resistencia', 0.60, 0.70],
  ['Z3', 'Tempo', 0.70, 0.80], ['Z4', 'Umbral', 0.80, 0.90],
  ['Z5', 'Máximo', 0.90, 1.00]
];

// Minutos disponibles por día (L..D). Compatible con perfiles antiguos (días + minutos entre semana / finde).
export function availOf(a) {
  if (Array.isArray(a.avail)) return a.avail.map(m => +m || 0);
  return ['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((d, i) => (a.days ?? []).includes(d) ? +(i >= 5 ? a.weekendMin : a.weekdayMin) || 0 : 0);
}

const num = v => (v === '' || v == null || isNaN(+v)) ? null : +v;

// prev = perfil anterior (al editar): conserva la fecha de alta y el historial.
export function buildProfile(a, prev = null) {
  const age = num(a.age), weight = num(a.weight);

  // Nivel de precisión según el equipo.
  const level = a.powerMeter ? 3 : a.hrMonitor ? 2 : 1;

  // FC máxima: la del usuario o estimación de Tanaka (208 − 0,7 × edad).
  let hrMax = num(a.hrMax), hrMaxEstimated = false;
  if (!hrMax && age) { hrMax = Math.round(208 - 0.7 * age); hrMaxEstimated = true; }

  // FTP: el del usuario o estimación por experiencia (W/kg × peso).
  let ftp = num(a.ftp), ftpEstimated = false;
  if (!ftp && weight) { ftp = Math.round((WKG_BY_YEARS[a.years] ?? 2.5) * weight); ftpEstimated = true; }

  // Zonas contiguas: cada una empieza 1 W por encima de donde acaba la anterior.
  const powerZones = ftp ? POWER_ZONES.map(([id, name, , hi], k) => ({
    id, name, min: k ? Math.round(POWER_ZONES[k - 1][3] * ftp) + 1 : 0, max: hi ? Math.round(hi * ftp) : null
  })) : [];
  const hrZones = hrMax ? HR_ZONES.map(([id, name, lo, hi], k) => ({
    id, name, min: Math.round(lo * hrMax) + (k ? 1 : 0), max: Math.round(hi * hrMax)
  })) : [];

  const now = new Date().toISOString();
  const history = [...(prev?.history ?? [])];
  const last = history.at(-1);
  const point = { date: now, ftp, weight, hrRest: num(a.hrRest) };
  if (!last || last.ftp !== point.ftp || last.weight !== point.weight || last.hrRest !== point.hrRest) history.push(point);

  return {
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
    history,
    answers: a,
    level,
    ftp, ftpEstimated,
    wkg: ftp && weight ? +(ftp / weight).toFixed(2) : null,
    hrMax, hrMaxEstimated,
    hrRest: num(a.hrRest),
    powerZones, hrZones
  };
}

export const LEVEL_NAMES = {
  1: 'Sensaciones (escala RPE 1–10)',
  2: 'Frecuencia cardíaca',
  3: 'Potencia'
};
