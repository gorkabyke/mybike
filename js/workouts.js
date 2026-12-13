// Biblioteca de sesiones. Cada plantilla construye sus bloques para una duración M (min).
// Bloque: { min, pct (% FTP), to? (final de una rampa), label }

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wu = (m = 10) => ({ min: m, pct: 50, to: 72, label: 'Calentamiento' });
const cd = (m = 8) => ({ min: m, pct: 62, to: 45, label: 'Vuelta a la calma' });
const z2 = (m, label = 'Resistencia') => ({ min: m, pct: 68, label });
const rep = (n, on, off) => Array.from({ length: n }, (_, i) => i < n - 1 ? [...on, off] : on).flat();
const used = bs => bs.reduce((s, b) => s + b.min, 0);
// Rellena con Z2 hasta llegar a M minutos (antes de la vuelta a la calma).
const fill = (M, bs, c = 8) => { const r = M - used(bs) - c; return [...bs, ...(r >= 3 ? [z2(r)] : []), cd(c)]; };

// Nº de series que caben: (M − fijo) / (serie + descanso)
const sets = (M, fixed, on, off, lo, hi) => clamp(Math.floor((M - fixed + off) / (on + off)), lo, hi);

export const KINDS = {
  rec: { name: 'Recuperación', color: '#5aa0ff' },
  end: { name: 'Resistencia', color: '#36c28a' },
  tempo: { name: 'Tempo / sweet spot', color: '#f2c14e' },
  thr: { name: 'Umbral', color: '#ff8a3d' },
  hi: { name: 'Alta intensidad', color: '#ff5a5a' },
  test: { name: 'Test', color: '#b57cff' },
  event: { name: 'Evento', color: '#ff6a1a' }
};

export const WORKOUTS = {
  rec: { name: 'Recuperación activa', kind: 'rec', max: 60,
    purpose: 'Mover las piernas sin cansarte para asimilar el trabajo de los días anteriores.',
    tips: 'Desarrollo muy suave y cadencia alta (90–100 rpm). Si te sientes fuerte, no subas: el objetivo es recuperar.',
    build: M => [{ min: M, pct: 50, label: 'Rodaje muy suave' }] },
  z2: { name: 'Resistencia', kind: 'end',
    purpose: 'Construir la base aeróbica: más capilares, más mitocondrias y mejor uso de las grasas.',
    tips: 'Ritmo en el que puedes hablar en frases completas. Come algo cada 45 min si pasas de 90 min.',
    build: M => [wu(5), z2(M - 10), cd(5)] },
  z2cad: { name: 'Resistencia con cadencia', kind: 'end',
    purpose: 'Base aeróbica más técnica de pedaleo a cadencia alta.',
    tips: 'En los bloques de cadencia, 100–110 rpm sin botar en el sillín.',
    build: M => fill(M, [wu(10), ...rep(5, [{ min: 2, pct: 70, label: 'Cadencia alta (105 rpm)' }], z2(4))]) },
  long: { name: 'Fondo', kind: 'end',
    purpose: 'Resistencia de larga duración: la base de todo lo demás.',
    tips: 'Ritmo constante y cómodo. Come 40–60 g de hidratos por hora y bebe a menudo.',
    build: M => [wu(10), z2(M - 20, 'Fondo en Z2'), cd(10)] },
  long_tempo: { name: 'Fondo con tempo', kind: 'tempo',
    purpose: 'Resistencia larga con bloques a ritmo de marcha para acostumbrar al cuerpo a sostenerlo.',
    tips: 'Haz los bloques de tempo en la segunda mitad, ya con fatiga acumulada.',
    build: M => fill(M, [wu(15), z2(Math.max(10, Math.round((M - 75) / 2))), ...rep(2, [{ min: 20, pct: 82, label: 'Tempo' }], z2(10))], 10) },
  long_ss: { name: 'Fondo con sweet spot', kind: 'tempo',
    purpose: 'Simula el final de una marcha: esfuerzo fuerte con las piernas ya cansadas.',
    tips: 'Mantén la potencia estable en cada bloque; si cae más de un 5 %, acórtalo.',
    build: M => fill(M, [wu(15), z2(Math.max(10, Math.round((M - 80) / 2))), ...rep(3, [{ min: 15, pct: 90, label: 'Sweet spot' }], z2(5))], 10) },
  tempo: { name: 'Tempo', kind: 'tempo',
    purpose: 'Mejorar la resistencia a ritmo sostenido, como en una subida larga o un relevo.',
    tips: 'Respiración marcada pero controlada. Cadencia 85–95 rpm.',
    build: M => { const n = sets(M, 25, 15, 5, 2, 4); return fill(M, [wu(12), ...rep(n, [{ min: 15, pct: 83, label: 'Tempo' }], z2(5, 'Recuperación'))]); } },
  ss: { name: 'Sweet spot', kind: 'tempo',
    purpose: 'La forma más eficiente de subir el FTP: mucho estímulo con una fatiga moderada.',
    tips: 'Duro pero sostenible. Si en la última serie no llegas, baja un 3 % en vez de parar.',
    build: M => { const n = sets(M, 25, 12, 4, 2, 5); return fill(M, [wu(12), ...rep(n, [{ min: 12, pct: 90, label: 'Sweet spot' }], z2(4, 'Recuperación'))]); } },
  climb: { name: 'Fuerza en subida', kind: 'tempo', climb: true,
    purpose: 'Fuerza específica: series en subida con cadencia baja.',
    tips: 'Cadencia 55–65 rpm, sentado y con el tronco quieto. Ideal en un puerto de pendiente constante.',
    build: M => { const n = sets(M, 25, 8, 4, 3, 5); return fill(M, [wu(15), ...rep(n, [{ min: 8, pct: 88, label: 'Subida a 60 rpm' }], z2(4, 'Bajada / recuperación'))]); } },
  thr: { name: 'Umbral', kind: 'thr',
    purpose: 'Elevar el FTP trabajando justo en él.',
    tips: 'Empieza la primera serie un poco por debajo y estabiliza. Cadencia 90 rpm.',
    build: M => { const n = sets(M, 27, 8, 4, 3, 6); return fill(M, [wu(15), ...rep(n, [{ min: 8, pct: 100, label: 'Umbral' }], z2(4, 'Recuperación'))]); } },
  ou: { name: 'Over-unders', kind: 'thr',
    purpose: 'Enseñar al cuerpo a limpiar lactato mientras sigues empujando, como en un cambio de ritmo.',
    tips: 'Los "over" son cortos pero exigentes; vuelve al "under" sin parar de pedalear fuerte.',
    build: M => { const n = sets(M, 25, 9, 5, 2, 4);
      const set = rep(3, [{ min: 2, pct: 95, label: 'Under' }], { min: 1, pct: 108, label: 'Over' }).concat({ min: 1, pct: 108, label: 'Over' });
      return fill(M, [wu(15), ...rep(n, set, z2(5, 'Recuperación'))]); } },
  vo2: { name: 'VO2max', kind: 'hi',
    purpose: 'Aumentar tu techo aeróbico, que es lo que luego permite subir el umbral.',
    tips: 'Las series duelen: respiración al máximo en el último minuto. Recupera pedaleando muy suave.',
    build: M => { const n = sets(M, 27, 4, 4, 4, 6); return fill(M, [wu(15), ...rep(n, [{ min: 4, pct: 115, label: 'VO2max' }], { min: 4, pct: 50, label: 'Recuperación' })]); } },
  vo2_30: { name: '30/30', kind: 'hi',
    purpose: 'Mucho tiempo cerca del VO2max con esfuerzos cortos y repetibles.',
    tips: '30 s fuerte y 30 s muy suave. Es más llevadero de lo que parece al principio y más duro al final.',
    build: M => fill(M, [wu(15), ...rep(2, rep(10, [{ min: 0.5, pct: 125, label: '30 s fuerte' }], { min: 0.5, pct: 50, label: '30 s suave' }), { min: 6, pct: 55, label: 'Recuperación' })]) },
  anaer: { name: 'Anaeróbica', kind: 'hi',
    purpose: 'Capacidad para ataques, rampas y cambios de ritmo.',
    tips: 'Esfuerzos muy fuertes de 1 minuto; recupera bien entre ellos.',
    build: M => fill(M, [wu(15), ...rep(8, [{ min: 1, pct: 135, label: '1 min muy fuerte' }], { min: 3, pct: 50, label: 'Recuperación' })]) },
  sprint: { name: 'Sprints', kind: 'hi',
    purpose: 'Potencia máxima y reclutamiento neuromuscular, con poca fatiga.',
    tips: 'Lanzado desde 30 km/h, de pie, al máximo. Recuperación completa entre sprints.',
    build: M => fill(M, [wu(15), ...rep(6, [{ min: 0.25, pct: 180, label: 'Sprint 15 s' }], z2(4.75, 'Recuperación'))]) },
  openers: { name: 'Activación', kind: 'hi', max: 60,
    purpose: 'Despertar las piernas antes de un día importante sin cansarlas.',
    tips: 'Corta y con chispa. Termina con sensación de querer más.',
    build: M => fill(Math.min(M, 50), [wu(15), ...rep(3, [{ min: 1, pct: 110, label: '1 min a ritmo de carrera' }], { min: 2, pct: 55, label: 'Suave' }), ...rep(3, [{ min: 0.25, pct: 160, label: 'Arrancada 15 s' }], { min: 1.75, pct: 55, label: 'Suave' })]) },
  test20: { name: 'Test FTP (20 min)', kind: 'test',
    purpose: 'Medir tu FTP real para ajustar todas las zonas. FTP ≈ 95 % de la potencia media de los 20 min.',
    tips: 'Mejor en una subida larga y constante o en rodillo. Empieza conservador y acaba vaciado.',
    build: M => [wu(15), { min: 5, pct: 105, label: 'Esfuerzo de apertura' }, { min: 10, pct: 55, label: 'Suave' }, { min: 20, pct: 103, label: '20 min al máximo sostenible' }, cd(10)] },
  ramp: { name: 'Test de rampa', kind: 'test',
    purpose: 'Medir tu FTP en rodillo. FTP ≈ 75 % de la potencia del último minuto completado.',
    tips: 'Cada minuto sube la carga; aguanta hasta no poder mantener la potencia.',
    build: M => [{ min: 5, pct: 45, label: 'Calentamiento' }, ...Array.from({ length: 20 }, (_, i) => ({ min: 1, pct: 50 + 6 * i, label: `Escalón ${i + 1}` })), cd(10)] },
  event: { name: 'Día del evento', kind: 'event',
    purpose: 'El objetivo del plan. Sal a disfrutarlo.',
    tips: 'Empieza por debajo de tu ritmo, come desde el primer momento y guarda fuerzas para el final.',
    build: M => [{ min: M, pct: 75, label: 'Evento' }] }
};

export function buildSession(id, M) {
  const w = WORKOUTS[id];
  return w.build(Math.round(Math.min(M, w.max ?? M)));
}

// Métricas: duración, factor de intensidad (IF) y TSS.
export function metrics(blocks) {
  let min = 0, sq = 0;
  for (const b of blocks) { const p = ((b.pct + (b.to ?? b.pct)) / 2) / 100; min += b.min; sq += b.min * p * p; }
  const IF = Math.sqrt(sq / min);
  return { min: Math.round(min), IF: +IF.toFixed(2), tss: Math.round((min / 60) * IF * IF * 100) };
}

export const zoneOf = pct => pct <= 55 ? 0 : pct <= 75 ? 1 : pct <= 90 ? 2 : pct <= 105 ? 3 : pct <= 120 ? 4 : pct <= 150 ? 5 : 6;
export const ZONE_COLORS = ['#7d8694', '#5aa0ff', '#36c28a', '#f2c14e', '#ff8a3d', '#ff5a5a', '#d94bd6'];
const RPE = ['2', '3–4', '5–6', '7', '8–9', '9', '10'];

// Objetivo de un bloque según el nivel de precisión del perfil.
export function target(b, p) {
  const z = zoneOf(Math.max(b.pct, b.to ?? 0));
  if (p.level === 3 && p.ftp) {
    const w = x => Math.round(x * p.ftp / 100);
    return b.to ? `${w(b.pct)}→${w(b.to)} W` : b.pct >= 150 ? 'máximo' : `${w(b.pct)} W`;
  }
  if (p.level === 2 && p.hrZones.length) {
    const h = p.hrZones[Math.min(z, 4)];
    return z >= 5 ? 'máximo (la FC no llega a tiempo)' : `${h.min}–${h.max} ppm`;
  }
  return `RPE ${RPE[z]}`;
}
