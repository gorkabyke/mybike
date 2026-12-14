// Generador del plan. La disponibilidad de cada día es capacidad, no obligación:
// cada semana calcula la carga objetivo, coloca primero la salida larga y las sesiones
// clave donde caben y solo rellena otros días si hace falta.
import { availOf } from './profile.js';
import { WORKOUTS } from './workouts.js';

export const DAY_KEYS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];      // índice 0 = lunes
export const PHASES = { base: 'Base', build: 'Construcción', peak: 'Pico', consol: 'Consolidación', taper: 'Puesta a punto' };

const iso = d => d.toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; };
const dayIdx = d => (d.getUTCDay() + 6) % 7;
const r5 = m => Math.round(m / 5) * 5;
const dist = (x, y) => { const d = Math.abs(x - y); return Math.min(d, 7 - d); };

export function weekStartOf(date) {
  const t = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  return iso(addDays(t, -dayIdx(t)));
}
function mondayOnOrAfter(today) {
  const t = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  return addDays(t, (7 - dayIdx(t)) % 7);
}

function phasesFor(n, isEvent) {
  if (isEvent) {
    const peak = n >= 6 ? 2 : 1, build = Math.max(1, Math.round((n - 1 - peak) * 0.45)), base = Math.max(0, n - 1 - peak - build);
    return [...Array(base).fill('base'), ...Array(build).fill('build'), ...Array(peak).fill('peak'), 'taper'].slice(-n);
  }
  const base = Math.round(n * 0.4), build = Math.round(n * 0.35);
  return [...Array(base).fill('base'), ...Array(build).fill('build'), ...Array(n - base - build).fill('consol')];
}

function keysFor(phase, goal, a, w) {
  const climby = (+a.eventElev || 0) >= 1500, alt = w % 2;
  switch (phase) {
    case 'base': return goal === 'comeback' ? ['z2cad'] : goal === 'ftp' ? ['ss', 'tempo'] : ['tempo', alt ? 'sprint' : 'z2cad'];
    case 'build': return goal === 'endurance' || goal === 'weight' ? ['ss', climby ? 'climb' : 'thr'] : [alt ? 'ou' : 'thr', climby && alt ? 'climb' : 'vo2'];
    case 'peak': return [alt ? 'vo2_30' : 'vo2', goal === 'event' ? 'ou' : 'anaer'];
    case 'consol': return [alt ? 'vo2' : 'thr', 'ss'];
    case 'taper': return [];
  }
}
const LONG = { base: 'long', build: 'long_tempo', peak: 'long_ss', consol: 'long_tempo', taper: 'z2' };
// Minutos mínimos de cada sesión clave.
const KEY_MIN = { ss: 50, tempo: 55, thr: 55, ou: 60, vo2: 50, vo2_30: 50, anaer: 50, sprint: 45, climb: 55, z2cad: 45, test20: 60, ramp: 40, openers: 30 };
const KEY_MAX = 90;

// Estructura del plan (inicio, nº de semanas y fases): solo cambia si cambia el objetivo.
function structure(a, today) {
  const start = mondayOnOrAfter(today);
  const isEvent = a.goal === 'event' && a.eventDate;
  const ev = isEvent ? new Date(a.eventDate + 'T00:00:00Z') : null;
  const n = isEvent ? Math.max(3, Math.min(40, Math.floor((ev - start) / 864e5 / 7) + 1)) : 12;
  return { start: iso(start), n, phases: phasesFor(n, isEvent), sig: `${a.goal}|${a.eventDate ?? ''}` };
}

// Genera el plan, o lo regenera desde la semana actual conservando el pasado y los ajustes (prev).
export function generatePlan(profile, today = new Date(), prev = null) {
  const a = profile.answers;
  const st0 = structure(a, today);
  const keep = prev && prev.sig === st0.sig;
  const st = keep ? { start: prev.start, n: prev.weeks.length, phases: prev.weeks.map(w => w.phase), sig: prev.sig } : st0;
  const overrides = keep ? prev.overrides ?? {} : {};
  const mods = keep ? prev.adapt?.mods ?? [] : [];
  const fromWeek = keep ? weekStartOf(today) : st.start;
  const todayK = iso(new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())));
  const base = availOf(a);
  const isEvent = a.goal === 'event' && a.eventDate;
  const testId = (a.trainerDays ?? []).length ? 'ramp' : 'test20';
  const startD = new Date(st.start + 'T00:00:00Z');
  const capacity0 = base.reduce((s, m) => s + m, 0);
  const vol0 = Math.min(capacity0, Math.max(120, (+a.hours || 4) * 60));
  let cycle = 0, debt = 0;

  const weeks = st.phases.map((phase, w) => {
    const ws = iso(addDays(startD, w * 7));
    cycle = st.phases[w - 1] === phase ? cycle + 1 : 0;
    if (ws < fromWeek && prev?.weeks[w]) return prev.weeks[w];            // el pasado no se toca

    const recovery = (w + 1) % 4 === 0 && ['base', 'build', 'consol'].includes(phase);
    let factor = recovery ? 0.6 : phase === 'taper' ? 0.55 : phase === 'peak' ? 0.95 : [0.85, 0.93, 1][cycle % 3];
    if (a.goal === 'comeback' && w < 2) factor *= 0.7;
    // Adaptación (fase 5): subidas de carga aceptadas y semanas suavizadas por fatiga.
    for (const m of mods) if (m.kind === 'scale' && m.from <= ws && (!m.until || ws <= m.until) && phase !== 'taper') factor *= m.f;
    const soft = mods.find(m => m.kind === 'soften' && m.week === ws);
    if (soft) factor *= soft.f;
    let avail = overrides[ws] ?? base;
    // Semana en curso ya generada: los días pasados se conservan tal cual.
    const live = keep && prev.weeks[w] && ws <= todayK && todayK < iso(addDays(new Date(ws + 'T00:00:00Z'), 7));
    const kept = live ? prev.weeks[w].sessions.filter(s => s.date < todayK) : [];
    const pastIdx = live ? dayIdx(new Date(todayK + 'T00:00:00Z')) : 0;
    if (live) avail = avail.map((m, i) => i < pastIdx ? 0 : m);
    const capacity = avail.reduce((s, m) => s + m, 0) + kept.reduce((t, s) => t + s.min, 0);
    const ideal = r5(Math.min(capacity0, vol0 * (1 + 0.03 * w)) * factor);     // carga sin ajustes

    // Equilibrio: parte de lo perdido antes (máx. +15 %), nunca en descarga ni puesta a punto.
    let extra = 0;
    if (debt > 0 && !recovery && phase !== 'taper') { extra = Math.min(debt * 0.5, ideal * 0.15); debt -= extra; }
    debt *= 0.5;
    const target = Math.min(capacity, ideal + extra);

    let keys = recovery ? [] : keysFor(phase, a.goal, a, w).slice(0, capacity >= 240 ? 2 : 1);
    const needsTest = profile.level === 3 && ((w === 0 && profile.ftpEstimated) || (recovery && st.phases[w + 1] && st.phases[w + 1] !== phase));
    if (needsTest) keys = [testId, ...keys].slice(0, Math.max(1, keys.length));
    if (soft) keys = keys.slice(0, soft.maxKeys);
    keys = keys.filter(k => !kept.some(s => s.id === k));
    const keptMin = kept.reduce((t, s) => t + s.min, 0);
    const longId = kept.some(s => s.id.startsWith('long')) ? null : recovery ? 'z2' : LONG[phase];

    const sessions = [...kept.map(s => ({ ...s, day: dayIdx(new Date(s.date + 'T00:00:00Z')) })),
      ...allocate(avail, Math.max(0, target - keptMin), keys, longId, a, kept.map(s => dayIdx(new Date(s.date + 'T00:00:00Z'))),
        kept.filter(s => isHardId(s.id)).map(s => dayIdx(new Date(s.date + 'T00:00:00Z'))), target)
        .map(s => ({ ...s, date: iso(addDays(startD, w * 7 + s.day)), indoor: (a.trainerDays ?? []).includes(DAY_KEYS[s.day]) }))];

    const planned = sessions.reduce((t, s) => t + s.min, 0);
    if (overrides[ws]) debt += Math.max(0, ideal - planned);

    if (isEvent && w === st.n - 1 && !kept.some(s => s.id === 'event')) eventWeek(sessions, a);
    sessions.forEach(s => delete s.day);
    sessions.sort((x, y) => x.date.localeCompare(y.date));
    applyMods(sessions, mods.filter(m => m.week === ws), a, avail, ws);
    return { n: w + 1, phase, recovery, start: ws, adjusted: !!overrides[ws], softened: !!soft, target: r5(target), sessions };
  });

  return { createdAt: prev?.createdAt ?? new Date().toISOString(), updatedAt: new Date().toISOString(),
    goal: a.goal, sig: st.sig, start: st.start, overrides, weeks,
    adapt: { ...(prev?.adapt ?? {}), mods, proposals: keep ? prev.adapt?.proposals ?? [] : [] } };
}

export const HARD_KINDS = ['tempo', 'thr', 'hi', 'test'];
export const isHardId = id => HARD_KINDS.includes(WORKOUTS[id]?.kind) || id.startsWith('long');
export { KEY_MIN };

// Cambios puntuales de la adaptación sobre una semana ya repartida.
// recovery: sesiones duras de esos días → recuperación · move: sesión fallada recolocada · test: test de FTP.
function applyMods(sessions, mods, a) {
  for (const m of mods) {
    if (m.kind === 'recovery' && m.drop) {
      for (let i = sessions.length - 1; i >= 0; i--) if (m.dates.includes(sessions[i].date) && sessions[i].id !== 'event') sessions.splice(i, 1);
    } else if (m.kind === 'recovery') {
      for (const s of sessions) if (m.dates.includes(s.date) && s.id !== 'event' && isHardId(s.id)) {
        Object.assign(s, { id: 'rec', min: Math.min(s.min, 60), adapted: m.key });
      }
    }
    if (m.kind === 'swap') {      // movimiento manual: la sesión m.id pasa de m.from a m.to (se intercambia si hay otra)
      const x = sessions.find(s => s.date === m.from && s.id === m.id);
      if (x) { const y = sessions.find(s => s.date === m.to); x.date = m.to; if (y) y.date = m.from; sessions.sort((p, q) => p.date.localeCompare(q.date)); }
    }
    if (m.kind === 'move' || m.kind === 'test') {
      const at = m.kind === 'move' ? m.to : m.date;
      const i = sessions.findIndex(s => s.date === at);
      const ses = { date: at, id: m.id, min: m.min, indoor: (a.trainerDays ?? []).includes(DAY_KEYS[dayIdx(new Date(at + 'T00:00:00Z'))]), adapted: m.key, ...(m.from ? { from: m.from } : {}) };
      if (i < 0) { sessions.push(ses); sessions.sort((x, y) => x.date.localeCompare(y.date)); }
      else if (sessions[i].id === m.id || (!isHardId(sessions[i].id) && sessions[i].id !== 'event')) sessions[i] = ses;
    }
  }
}

// Reparte una semana: salida larga → sesiones clave → relleno, respetando minutos y separando días duros.
function allocate(avail, target, keys, longId, a, taken = [], takenHard = [], longBase = target) {
  const days = avail.map((m, i) => m >= 30 && !taken.includes(i) ? i : -1).filter(i => i >= 0);
  const plan = [], hard = [...takenHard];
  let left = target;
  const free = () => days.filter(i => !plan.some(s => s.day === i));
  const sep = i => hard.length ? Math.min(...hard.map(h => dist(i, h))) : 7;

  // 1. Salida larga: en su día si caben ≥ 90 min; si no, en el día con más tiempo.
  const longPref = DAY_KEYS.indexOf(a.longDay);
  const longDay = avail[longPref] >= 90 ? longPref : days.filter(i => avail[i] >= 90).sort((x, y) => avail[y] - avail[x])[0];
  if (longId && longDay != null && left >= 75) {
    const min = r5(Math.min(avail[longDay], left, Math.max(90, longBase * 0.4)));
    const id = longId !== 'long' && longId !== 'z2' && min < 100 ? 'long' : longId;
    plan.push({ day: longDay, id, min }); left -= min;
    if (id !== 'z2') hard.push(longDay);
  }

  // 2. Sesiones clave donde quepan, lo más separadas posible de otros días duros.
  for (const k of keys) {
    const need = KEY_MIN[k];
    if (left < need && plan.length) break;
    const cands = free().filter(i => avail[i] >= need);
    if (!cands.length) continue;
    const best = cands.reduce((b, i) => sep(i) > sep(b) || (sep(i) === sep(b) && avail[i] > avail[b]) ? i : b);
    const min = r5(Math.max(need, Math.min(avail[best], KEY_MAX, left)));
    plan.push({ day: best, id: k, min }); left -= min; hard.push(best);
  }

  // 3. Relleno con resistencia solo si queda carga: primero días no pegados a uno duro.
  const rest = free().sort((x, y) => (sep(y) > 1) - (sep(x) > 1) || avail[y] - avail[x]);
  for (const i of rest) {
    if (left < 30) break;
    const min = r5(Math.min(avail[i], left, 150));
    if (min < 30) continue;
    plan.push({ day: i, id: sep(i) === 1 && min <= 60 ? 'rec' : 'z2', min }); left -= min;
  }
  return plan.sort((x, y) => x.day - y.day);
}

// Semana del evento: el evento en su fecha, activación el día anterior disponible, suave después.
function eventWeek(sessions, a) {
  const ev = a.eventDate;
  for (const s of sessions) if (s.date > ev) s.id = 'rec';
  const before = sessions.filter(s => s.date < ev);
  if (before.length) Object.assign(before.at(-1), { id: 'openers', min: 45 });
  const evMin = Math.round((+a.eventKm || 100) / 25 * 60);
  const e = sessions.find(s => s.date === ev);
  if (e) Object.assign(e, { id: 'event', min: evMin });
  else sessions.push({ date: ev, id: 'event', min: evMin, indoor: false });
  sessions.sort((x, y) => x.date.localeCompare(y.date));
}
