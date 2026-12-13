// Generador del plan: periodización por bloques y reparto de sesiones en la semana.
const DAY_KEYS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];          // índice 0 = lunes
export const PHASES = {
  base: 'Base', build: 'Construcción', peak: 'Pico', consol: 'Consolidación', taper: 'Puesta a punto'
};

const iso = d => d.toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; };
const dayIdx = d => (d.getUTCDay() + 6) % 7;                     // lunes = 0

function mondayOnOrAfter(today) {
  const t = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  return addDays(t, (7 - dayIdx(t)) % 7);
}

// Fases de cada semana.
function phasesFor(n, isEvent) {
  const out = [];
  if (isEvent) {
    const peak = n >= 6 ? 2 : 1, build = Math.max(1, Math.round((n - 1 - peak) * 0.45)), base = Math.max(0, n - 1 - peak - build);
    out.push(...Array(base).fill('base'), ...Array(build).fill('build'), ...Array(peak).fill('peak'), 'taper');
  } else {
    const base = Math.round(n * 0.4), build = Math.round(n * 0.35);
    out.push(...Array(base).fill('base'), ...Array(build).fill('build'), ...Array(n - base - build).fill('consol'));
  }
  return out.slice(-n);
}

// Sesiones clave por fase y objetivo (hasta 2 por semana).
function keysFor(phase, goal, a, weekIdx) {
  const climby = (+a.eventElev || 0) >= 1500;
  const alt = weekIdx % 2;
  switch (phase) {
    case 'base': return goal === 'comeback' ? ['z2cad'] : goal === 'ftp' ? ['ss', 'tempo'] : ['tempo', alt ? 'sprint' : 'z2cad'];
    case 'build': return goal === 'endurance' || goal === 'weight' ? ['ss', climby ? 'climb' : 'thr']
      : [alt ? 'ou' : 'thr', climby && alt ? 'climb' : 'vo2'];
    case 'peak': return [alt ? 'vo2_30' : 'vo2', goal === 'event' ? 'ou' : 'anaer'];
    case 'consol': return [alt ? 'vo2' : 'thr', 'ss'];
    case 'taper': return [];
  }
}
const LONG = { base: 'long', build: 'long_tempo', peak: 'long_ss', consol: 'long_tempo', taper: 'z2' };

// Distancia circular entre días de la semana.
const dist = (x, y) => { const d = Math.abs(x - y); return Math.min(d, 7 - d); };

export function generatePlan(profile, today = new Date()) {
  const a = profile.answers;
  const days = DAY_KEYS.map((k, i) => (a.days ?? []).includes(k) ? i : -1).filter(i => i >= 0);
  const longIdx = DAY_KEYS.indexOf(a.longDay);
  const minutesFor = i => i >= 5 ? +a.weekendMin : +a.weekdayMin;
  const start = mondayOnOrAfter(today);
  const isEvent = a.goal === 'event' && a.eventDate;
  const eventDate = isEvent ? new Date(a.eventDate + 'T00:00:00Z') : null;
  const n = isEvent ? Math.max(3, Math.min(40, Math.floor((eventDate - start) / 864e5 / 7) + 1)) : 12;
  const phases = phasesFor(n, isEvent);
  const testId = (a.trainerDays ?? []).length ? 'ramp' : 'test20';
  let cycle = 0;

  const weeks = phases.map((phase, w) => {
    // Semana de descarga cada 4 (nunca en pico ni puesta a punto).
    cycle = phases[w - 1] === phase ? cycle + 1 : 0;
    const recovery = (w + 1) % 4 === 0 && (phase === 'base' || phase === 'build' || phase === 'consol');
    let factor = recovery ? 0.6 : phase === 'taper' ? 0.55 : phase === 'peak' ? 0.9 : [0.8, 0.9, 1][cycle % 3];
    if (a.goal === 'comeback' && w < 2) factor *= 0.7;

    // Sesiones clave de la semana.
    let keys = recovery ? [] : keysFor(phase, a.goal, a, w).slice(0, days.length >= 4 ? 2 : 1);
    const needsTest = profile.level === 3 && ((w === 0 && profile.ftpEstimated) || (recovery && phases[w + 1] && phases[w + 1] !== phase));
    if (needsTest) keys = [testId, ...keys].slice(0, Math.max(1, keys.length));

    // Reparto: salida larga en su día; claves lo más separadas posible de otros días duros.
    const plan = {};
    const longDay = days.includes(longIdx) ? longIdx : days.reduce((b, i) => minutesFor(i) > minutesFor(b) ? i : b, days[0]);
    if (longDay != null) plan[longDay] = recovery ? 'z2' : LONG[phase];
    const hard = longDay != null && !recovery ? [longDay] : [];
    for (const k of keys) {
      const free = days.filter(i => plan[i] == null);
      if (!free.length) break;
      const best = free.reduce((b, i) => {
        const s = hard.length ? Math.min(...hard.map(h => dist(i, h))) : 7;
        const sb = hard.length ? Math.min(...hard.map(h => dist(b, h))) : 7;
        return s > sb ? i : b;
      }, free[0]);
      plan[best] = k; hard.push(best);
    }
    // Resto: resistencia, o recuperación si va justo detrás de un día duro.
    for (const i of days) if (plan[i] == null)
      plan[i] = days.length >= 4 && hard.includes((i + 6) % 7) ? 'rec' : 'z2';

    const sessions = days.map(i => {
      const date = iso(addDays(start, w * 7 + i));
      const id = plan[i];
      const base = minutesFor(i) * (id.startsWith('test') || id === 'ramp' ? 1 : factor);
      return { date, id, min: Math.max(30, Math.round(base / 5) * 5), indoor: (a.trainerDays ?? []).includes(DAY_KEYS[i]) };
    });

    // Semana del evento: el evento en su fecha y activación el día disponible anterior.
    if (isEvent && w === n - 1) {
      const ev = iso(eventDate);
      const before = sessions.filter(s => s.date < ev);
      for (const s of sessions) if (s.date > ev) s.id = 'rec';
      if (before.length) Object.assign(before.at(-1), { id: 'openers', min: 45 });
      const e = sessions.find(s => s.date === ev);
      const evMin = Math.round((+a.eventKm || 100) / 25 * 60);
      if (e) Object.assign(e, { id: 'event', min: evMin });
      else sessions.push({ date: ev, id: 'event', min: evMin, indoor: false });
      sessions.sort((x, y) => x.date.localeCompare(y.date));
    }
    return { n: w + 1, phase, recovery, start: iso(addDays(start, w * 7)), sessions };
  });

  return { createdAt: new Date().toISOString(), goal: a.goal, start: iso(start), weeks };
}
