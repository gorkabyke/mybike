// Motor de adaptación (fase 5): revisa entrenos, sensaciones y frescura y ajusta el plan.
// Lo que protege (recuperación, semana suave, recolocar una sesión fallada) se aplica solo,
// se explica y se puede deshacer. Lo que sube la carga o cambia el FTP se propone.
import * as store from './store.js';
import { generatePlan, weekStartOf, isHardId, KEY_MIN } from './plan.js';
import { WORKOUTS, buildSession, metrics } from './workouts.js';
import { loadSeries } from './analysis.js';
import { availOf, buildProfile } from './profile.js';
import { todayISO, fmtDate } from './ui.js';

const addD = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const wsOf = d => weekStartOf(new Date(d + 'T12:00:00'));
const dIdx = d => (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7;
const wd = d => fmtDate(d, { weekday: 'long' });
const wdn = d => fmtDate(d, { weekday: 'long', day: 'numeric' });
const name = id => WORKOUTS[id]?.name ?? id;
const median = v => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

// RPE esperado de cada tipo de sesión (1–10).
const EXP_RPE = { rec: 2, end: 4, tempo: 6, thr: 7, hi: 8, test: 9, event: 7 };
export const expectedRPE = id => id.startsWith('long') ? 5 : EXP_RPE[WORKOUTS[id]?.kind] ?? 4;

export const getWellness = async () => (await store.get('wellness')) ?? {};
export async function saveWellness(date, entry) {
  const w = await getWellness();
  w[date] = { ...w[date], ...entry };
  // Solo se guardan los últimos 120 días.
  const keep = Object.keys(w).sort().slice(-120);
  await store.set('wellness', Object.fromEntries(keep.map(k => [k, w[k]])));
}

const allSessions = plan => plan.weeks.flatMap(w => w.sessions);
const availFor = (plan, profile, d) => (plan.overrides?.[wsOf(d)] ?? availOf(profile.answers))[dIdx(d)] ?? 0;
const actsOn = (acts, d) => acts.filter(a => a.date === d);

// Busca un día para una sesión exigente: entre from y to, con tiempo suficiente,
// sin otra sesión dura ese día ni pegada, y nunca el día del evento ni el anterior.
function findSlot(plan, profile, acts, need, from, to, skip = []) {
  const ss = allSessions(plan), at = d => ss.find(s => s.date === d);
  const ev = ss.find(s => s.id === 'event')?.date;
  const hardOn = d => { const s = at(d); return (s && isHardId(s.id) && !skip.includes(d)) || actsOn(acts, d).some(a => (a.IF ?? 0) >= 0.85); };
  for (let d = from; d <= to; d = addD(d, 1)) {
    if (d === ev || (ev && addD(d, 1) === ev)) continue;
    if (d === todayISO() && actsOn(acts, d).length) continue;
    const cur = at(d);
    if (cur && (isHardId(cur.id) || cur.id === 'event')) continue;
    if (availFor(plan, profile, d) < need) continue;
    if (hardOn(addD(d, -1)) || hardOn(addD(d, 1))) continue;
    return { date: d, replaced: cur?.id ?? null };
  }
  return null;
}

// ---------- Reglas ----------
function rules(plan, profile, acts, well, t) {
  const A = plan.adapt, out = [], props = [];
  const seen = key => A.mods.some(m => m.key === key) || A.log.some(l => l.key === key) || A.dismissed.includes(key) || A.proposals.some(p => p.key === key);
  const ss = allSessions(plan), at = d => ss.find(s => s.date === d);
  const ws = wsOf(t), we = addD(ws, 6);
  const fatigueOn = A.mods.some(m => m.kind === 'soften' && m.week === ws);

  // 1. Fatiga: RPE alto con potencia baja, FC en reposo alta o piernas cargadas y mal sueño.
  // Tras un aviso de fatiga, 5 días de margen y solo cuentan las señales posteriores.
  const lastF = A.log.filter(l => /^(fatigue|tired|sick):/.test(l.key) && !l.undone).map(l => l.at).sort().at(-1) ?? '';
  const reasons = [];
  const recent = acts.filter(a => a.date >= addD(t, -7) && a.date < t && a.date > lastF && a.rpe);
  const heavy = recent.filter(a => {
    const s = at(a.date); if (!s || s.id === 'event') return false;
    const p = metrics(buildSession(s.id, s.min));
    return a.rpe >= expectedRPE(s.id) + 2 && a.min <= p.min * 1.3 && (a.IF == null || a.IF < p.IF * 0.92);
  });
  if (heavy.length >= 2) reasons.push(`${heavy.length} entrenos te han costado mucho más de lo normal (RPE ${heavy.map(a => a.rpe).join(' y ')})${heavy.some(a => a.IF != null) ? ' sin que la potencia lo justifique' : ''}`);
  const hrs = Object.entries(well).filter(([d, v]) => v.hr && d < addD(t, -2) && d >= addD(t, -30)).map(([, v]) => v.hr);
  const base = hrs.length >= 4 ? median(hrs) : profile.hrRest;
  if (base) {
    const last3 = [0, 1, 2].map(k => well[addD(t, -k)]?.hr).filter(Boolean);
    const high = last3.filter(h => h >= base + 7);
    if (high.length >= 2 || (well[t]?.hr ?? 0) >= base + 10) reasons.push(`tu FC en reposo está alta (${well[t]?.hr ?? high[0]} ppm frente a tus ${base} habituales)`);
  }
  const legs2 = [t, addD(t, -1)].map(d => well[d]);
  if (legs2.every(v => v?.legs === 'heavy') && legs2.some(v => v?.sleep === 'bad')) reasons.push('llevas dos días con las piernas cargadas y durmiendo mal');
  const fkey = `fatigue:${ws}`;
  if (lastF >= addD(t, -4)) reasons.length = 0;
  if (reasons.length && !seen(fkey)) {
    const mods = [{ kind: 'soften', week: ws, f: 0.7, maxKeys: 1 }];
    if (dIdx(t) >= 4) mods.push({ kind: 'soften', week: addD(ws, 7), f: 0.8, maxKeys: 1 });
    const days = [t, addD(t, 1)].filter(d => !(d === t && actsOn(acts, t).length));
    days.forEach(d => mods.push({ kind: 'recovery', week: wsOf(d), dates: [d] }));
    out.push({ key: fkey, title: 'Semana más suave por fatiga',
      text: `He detectado señales de fatiga: ${reasons.join('; ')}. Bajo la carga de ${dIdx(t) >= 4 ? 'lo que queda de semana y de la siguiente' : 'lo que queda de semana'} (un 30 % menos y una sola sesión exigente) y ${days.length > 1 ? 'hoy y mañana' : 'mañana'} toca recuperación. Si tienes molestias, fiebre o dolor, para y consulta a un médico.`,
      mods });
  }

  // 2. Frescura muy baja (TSB < −30): recuperación en los próximos dos días.
  const first = acts.map(a => a.date).sort()[0];
  if (first && first <= addD(t, -28)) {
    const series = loadSeries(acts, 30), tsb = Math.round(series.at(-1).tsb);
    const recentTsb = A.log.some(l => l.key.startsWith('tsb:') && l.key.slice(4) >= addD(t, -3));
    const days = [t, addD(t, 1)].filter(d => !(d === t && actsOn(acts, t).length));
    const hard = days.filter(d => at(d) && isHardId(at(d).id) && at(d).id !== 'event');
    if (tsb < -30 && !recentTsb && hard.length && !seen(`tsb:${t}`) && !reasons.length) {
      out.push({ key: `tsb:${t}`, title: 'Recuperación por acumulación de carga',
        text: `Tu frescura está en ${tsb} (por debajo de −30): llevas más carga de la que puedes asimilar. Cambio ${hard.map(d => `${name(at(d).id).toLowerCase()} del ${wd(d)}`).join(' y ')} por recuperación.`,
        mods: hard.map(d => ({ kind: 'recovery', week: wsOf(d), dates: [d] })) });
    }
  }

  // 3. Sesión clave fallada esta semana → se recoloca si cabe sin juntar días duros.
  if (!fatigueOn && !reasons.length) {
    for (const s of ss.filter(x => x.date >= ws && x.date < t && isHardId(x.id) && x.id !== 'event')) {
      const key = `move:${s.date}`;
      if (seen(key) || actsOn(acts, s.date).length || s.from) continue;
      if (ss.some(x => x.from === s.date)) continue;
      const need = s.id.startsWith('long') ? 90 : KEY_MIN[s.id] ?? 50;
      const slot = findSlot(plan, profile, acts, need, actsOn(acts, t).length ? addD(t, 1) : t, we);
      if (!slot) {
        out.push({ key, title: `${name(s.id)} del ${wd(s.date)}: no se recupera`,
          text: `No hay hueco esta semana para recolocarla sin juntar dos días exigentes, así que la dejamos pasar. Es mejor perder una sesión que acumular fatiga.`, mods: [] });
        continue;
      }
      const min = Math.min(s.min, availFor(plan, profile, slot.date));
      out.push({ key, title: `${name(s.id)} recolocada`,
        text: `La sesión de ${name(s.id).toLowerCase()} del ${wd(s.date)} no se hizo. La paso al ${wdn(slot.date)}${slot.replaced ? `, en lugar de ${name(slot.replaced).toLowerCase()}` : ''}, sin días exigentes pegados.`,
        mods: [{ kind: 'move', week: wsOf(slot.date), from: s.date, to: slot.date, id: s.id, min }] });
      break;   // una por revisión: la siguiente ya ve el plan actualizado
    }
  }

  // 4. Sesiones exigentes con RPE bajo de forma continuada → propuesta de subir la carga.
  const easy = acts.filter(a => a.date >= addD(t, -14) && a.rpe && at(a.date) && isHardId(at(a.date).id) && at(a.date).id !== 'event');
  const easyOnes = easy.filter(a => a.rpe <= expectedRPE(at(a.date).id) - 2);
  const scaled = A.mods.filter(m => m.kind === 'scale');
  const total = scaled.reduce((p, m) => p * m.f, 1);
  const lastScale = scaled.map(m => m.at).sort().at(-1);
  const next = addD(ws, 7);
  if (easyOnes.length >= 3 && easyOnes.length >= easy.length * 0.75 && !reasons.length && total < 1.15
      && (!lastScale || lastScale <= addD(t, -21)) && plan.weeks.some(w => w.start === next && w.phase !== 'taper') && !seen(`boost:${ws}`)) {
    props.push({ key: `boost:${ws}`, kind: 'mods', title: 'Puedes con más carga',
      text: `Tus últimas ${easyOnes.length} sesiones exigentes te han resultado fáciles (RPE ${easyOnes.map(a => a.rpe).join(', ')}). Propongo subir un 5 % la carga desde la semana que viene.`,
      accept: 'Subir un 5 %', mods: [{ kind: 'scale', from: next, f: 1.05, at: t }] });
  }

  // 5. Nuevo FTP a partir de esfuerzos máximos de las últimas 6 semanas.
  if (profile.level === 3 && profile.ftp) {
    const since = addD(t, -42), best = {};
    for (const a of acts) if (a.date >= since) for (const [d, w] of Object.entries(a.bests ?? {})) best[d] = Math.max(best[d] ?? 0, w);
    const c20 = best[1200] ? Math.round(best[1200] * 0.95) : 0, c60 = best[3600] ?? 0;
    const est = Math.max(c20, c60);
    if (est >= profile.ftp + Math.max(3, profile.ftp * 0.02) && !seen(`ftp:${est}`)) {
      props.push({ key: `ftp:${est}`, kind: 'ftp', ftp: est, title: `Nuevo FTP: ${est} W`,
        text: `${c20 >= c60 ? `Tu mejor esfuerzo de 20 minutos (${best[1200]} W)` : `Tu mejor hora (${c60} W)`} indica un FTP de unos ${est} W (ahora tienes ${profile.ftp} W). Puedes actualizarlo ya o confirmarlo con un test.`,
        accept: `Actualizar a ${est} W` });
    }
  }
  // FC máxima superada en una actividad.
  if (profile.level >= 2 && profile.hrMax) {
    const mx = Math.max(0, ...acts.filter(a => a.date >= addD(t, -90)).map(a => a.maxHr ?? 0));
    if (mx > profile.hrMax + 2 && mx < 230 && !seen(`hrmax:${mx}`)) {
      props.push({ key: `hrmax:${mx}`, kind: 'hrmax', hrMax: mx, title: `FC máxima: ${mx} ppm`,
        text: `En una salida reciente llegaste a ${mx} ppm, por encima de tu FC máxima (${profile.hrMax} ppm). Actualizarla corrige tus zonas de pulso.`, accept: `Usar ${mx} ppm` });
    }
  }
  return { out, props };
}

// Revisa el plan y aplica o propone cambios. Devuelve el plan (actualizado si hubo cambios).
export async function runAdapt(profile) {
  let plan = await store.get('plan');
  if (!plan || !profile) return plan;
  const acts = (await store.get('activities')) ?? [], well = await getWellness(), t = todayISO();
  const A = plan.adapt ??= {};
  A.mods ??= []; A.log ??= []; A.proposals ??= []; A.dismissed ??= [];
  let dirty = false;

  // Una sesión recolocada cuya fecha original al final tiene entreno (p. ej. llegó tarde de Strava): se anula.
  for (const m of A.mods.filter(m => m.kind === 'move' && m.to >= t && actsOn(acts, m.from).length)) {
    A.mods = A.mods.filter(x => x.key !== m.key);
    const l = A.log.find(x => x.key === m.key);
    if (l) Object.assign(l, { undone: true, text: l.text + ' (Anulado: al final sí hiciste la sesión.)' });
    dirty = true;
  }
  // Propuestas caducadas: subidas de semanas pasadas o FTP ya alcanzado.
  const before = A.proposals.length;
  A.proposals = A.proposals.filter(p => !(p.kind === 'ftp' && p.ftp <= profile.ftp) && !(p.kind === 'hrmax' && p.hrMax <= profile.hrMax) && !(p.key.startsWith('boost:') && p.key.slice(6) < wsOf(t)));
  dirty ||= A.proposals.length !== before;

  const { out, props } = rules(plan, profile, acts, well, t);
  const rigid = profile.answers.planStyle === 'rigid';
  for (const c of out) {
    if (rigid && c.mods.length) { A.proposals.push({ ...c, kind: 'mods', accept: 'Aplicar' }); continue; }
    A.mods.push(...c.mods.map(m => ({ ...m, key: c.key })));
    A.log.unshift({ key: c.key, at: t, title: c.title, text: c.text, undoable: c.mods.length > 0, seen: false });
  }
  A.proposals.push(...props);
  if (!out.length && !props.length && !dirty) return plan;
  A.log = A.log.slice(0, 40);
  if (out.length) plan = generatePlan(profile, new Date(), plan);
  await store.set('plan', plan);
  return plan;
}

// Registra un cambio hecho por el usuario (chat) con sus modificaciones y regenera.
export async function applyChange(profile, change) {
  let plan = await store.get('plan');
  const A = plan.adapt ??= {}; A.mods ??= []; A.log ??= []; A.proposals ??= []; A.dismissed ??= [];
  A.mods.push(...change.mods.map(m => ({ ...m, key: change.key })));
  // Cambios de disponibilidad (días que no puedes): se guarda lo anterior para poder deshacerlo.
  let undo;
  if (change.overrides) {
    plan.overrides ??= {}; undo = { overrides: {} };
    for (const [ws, av] of Object.entries(change.overrides)) { undo.overrides[ws] = plan.overrides[ws] ?? null; if (av) plan.overrides[ws] = av; else delete plan.overrides[ws]; }
  }
  A.log.unshift({ key: change.key, at: todayISO(), title: change.title, text: change.text, undoable: change.mods.length > 0 || !!undo, seen: true, ...(undo ? { undo } : {}) });
  plan = generatePlan(profile, new Date(), plan);
  await store.set('plan', plan);
  return plan;
}

export async function undoChange(profile, key) {
  let plan = await store.get('plan');
  const A = plan.adapt, l = A.log.find(x => x.key === key);
  A.mods = A.mods.filter(m => m.key !== key);
  if (l) Object.assign(l, { undone: true, seen: true });
  if (l?.undo?.overrides) for (const [ws, av] of Object.entries(l.undo.overrides)) { if (av) plan.overrides[ws] = av; else delete plan.overrides[ws]; }
  if (l?.undo?.ftp || l?.undo?.hrMax) {
    const p = await store.get('profile');
    const np = buildProfile({ ...p.answers, ...l.undo }, p);
    await store.set('profile', np); profile = np;
  }
  plan = generatePlan(profile, new Date(), plan);
  await store.set('plan', plan);
  return profile;
}

export async function markSeen(key) {
  const plan = await store.get('plan');
  const l = plan.adapt?.log.find(x => x.key === key);
  if (l) { l.seen = true; await store.set('plan', plan); }
}

// Responde a una propuesta: opt = 'yes' | 'test' | 'no'. Devuelve el perfil (puede cambiar).
export async function answerProposal(profile, key, opt) {
  let plan = await store.get('plan');
  const A = plan.adapt, p = A.proposals.find(x => x.key === key);
  A.proposals = A.proposals.filter(x => x.key !== key);
  if (!p) return profile;
  const log = (title, text, extra = {}) => A.log.unshift({ key, at: todayISO(), title, text, undoable: true, seen: true, ...extra });
  if (opt === 'no') A.dismissed.push(key);
  else if (p.kind === 'mods') {
    A.mods.push(...p.mods.map(m => ({ ...m, key })));
    log(p.title, p.text);
  } else if (p.kind === 'ftp' && opt === 'yes') {
    log(p.title, `FTP actualizado de ${profile.ftp} a ${p.ftp} W; tus zonas se han recalculado.`, { undo: { ftp: profile.ftp } });
    profile = buildProfile({ ...profile.answers, ftp: p.ftp }, profile);
    await store.set('profile', profile);
  } else if (p.kind === 'hrmax' && opt === 'yes') {
    log(p.title, `FC máxima actualizada de ${profile.hrMax} a ${p.hrMax} ppm; tus zonas se han recalculado.`, { undo: { hrMax: profile.answers.hrMax ?? '' } });
    profile = buildProfile({ ...profile.answers, hrMax: p.hrMax }, profile);
    await store.set('profile', profile);
  } else if (p.kind === 'ftp' && opt === 'test') {
    const acts = (await store.get('activities')) ?? [];
    const id = (profile.answers.trainerDays ?? []).length ? 'ramp' : 'test20';
    const t = todayISO();
    // Nunca en una semana suavizada por fatiga.
    const soft = A.mods.filter(m => m.kind === 'soften' && m.week >= wsOf(t)).map(m => m.week).sort().at(-1);
    const from = soft ? [addD(t, 1), addD(soft, 7)].sort()[1] : addD(t, 1);
    const slot = findSlot(plan, profile, acts, KEY_MIN[id], from, addD(from, 13));
    if (slot) {
      A.mods.push({ kind: 'test', week: wsOf(slot.date), date: slot.date, id, min: KEY_MIN[id], key });
      log('Test de FTP programado', `${name(id)} el ${wdn(slot.date)}${slot.replaced ? `, en lugar de ${name(slot.replaced).toLowerCase()}` : ''}. Hazlo descansado: el día anterior será suave.`);
    } else {
      A.dismissed.push(key);
      log('Test de FTP', 'No he encontrado un día adecuado en los próximos 10 días; te lo volveré a proponer más adelante.', { undoable: false });
    }
  }
  plan = generatePlan(profile, new Date(), plan);
  await store.set('plan', plan);
  return profile;
}

// ---------- Previsión de forma ----------
// Proyecta forma (CTL), fatiga (ATL) y frescura (TSB) hasta el evento (o el final del plan) con el TSS planificado.
export function forecast(plan, acts) {
  const t = todayISO(), ss = allSessions(plan);
  const ev = ss.find(s => s.id === 'event');
  const target = ev?.date ?? ss.at(-1)?.date;
  if (!target || target < t) return null;
  const hist = loadSeries(acts, 60), y = hist.at(-2) ?? { ctl: 0, atl: 0 };
  const plannedTss = d => ss.filter(s => s.date === d && s.id !== 'event').reduce((s, x) => s + metrics(buildSession(x.id, x.min)).tss, 0);
  let ctl = y.ctl, atl = y.atl;
  const ctlNow = hist.at(-1)?.ctl ?? 0;
  const series = [];
  let at = null;
  for (let d = t; d <= target; d = addD(d, 1)) {
    const done = actsOn(acts, d);
    const tss = d === target && ev ? 0 : done.length ? done.reduce((s, a) => s + (a.tss ?? 0), 0) : d === t || d > t ? plannedTss(d) : 0;
    const tsb = ctl - atl;
    if (d === target) at = { ctl: Math.round(ctl), atl: Math.round(atl), tsb: Math.round(tsb) };
    ctl += (tss - ctl) / 42; atl += (tss - atl) / 7;
    series.push({ date: d, ctl, atl, tsb });
  }
  const tsb = at.tsb;
  const label = tsb > 25 ? 'Muy fresco: podrías perder algo de forma' : tsb >= 5 ? 'Fresco y en forma: lo ideal' : tsb >= -10 ? 'Algo cargado' : 'Cargado';
  const advice = !ev ? '' : tsb > 25 ? 'La puesta a punto es larga para tu carga: puedes mantener algo más de intensidad la última semana.'
    : tsb >= 5 ? 'El plan te deja en el punto bueno para rendir ese día.'
    : 'Llegarías con fatiga: la puesta a punto debería ser más suave. El plan se irá ajustando con tus entrenos.';
  return { event: !!ev, date: target, ...at, ctlNow: Math.round(ctlNow), label, advice, series, few: acts.length < 10 };
}

export function forecastChart(f) {
  const W = 300, H = 90, s = f.series;
  if (s.length < 2) return '';
  const vals = s.flatMap(d => [d.ctl, d.tsb]), hi = Math.max(20, ...vals), lo = Math.min(-20, ...vals);
  const x = i => i / (s.length - 1) * W, yv = v => H - (v - lo) / (hi - lo) * H;
  const line = k => s.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${yv(d[k]).toFixed(1)}`).join('');
  return `<svg class="chart load" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="0" x2="${W}" y1="${yv(0)}" y2="${yv(0)}" class="ftpline"/>
    <path d="${line('tsb')}" class="l-tsb dash"/><path d="${line('ctl')}" class="l-ctl dash"/></svg>`;
}

// ---------- Tarjetas para la pestaña Hoy ----------
const LEGS = [['fresh', 'Frescas'], ['normal', 'Normales'], ['heavy', 'Cargadas']];
const SLEEP = [['bad', 'Mal'], ['ok', 'Normal'], ['good', 'Bien']];

export function checkinCard(entry, open) {
  if (!entry && !open) return `<button class="card checkin done" data-checkin-open><span><b>¿Cómo estás hoy?</b> <span class="muted small">pulso, sueño y piernas · 5 s</span></span><span class="muted">›</span></button>`;
  if (entry && !open) {
    const parts = [entry.hr && `FC ${entry.hr} ppm`, entry.sleep && `sueño ${SLEEP.find(x => x[0] === entry.sleep)[1].toLowerCase()}`,
      entry.legs && `piernas ${LEGS.find(x => x[0] === entry.legs)[1].toLowerCase()}`].filter(Boolean);
    return `<button class="card checkin done" data-checkin-open><span class="muted small">Hoy: ${parts.join(' · ')}</span><span class="muted small">Editar</span></button>`;
  }
  const chips = (k, opts) => `<div class="chips">${opts.map(([v, l]) => `<button type="button" class="chip${entry?.[k] === v ? ' on' : ''}" data-ck="${k}" data-v="${v}">${l}</button>`).join('')}</div>`;
  return `<div class="card checkin"><h2>¿Cómo estás hoy? <span class="opt">opcional</span></h2>
    <div class="ck-row"><label class="lbl">FC en reposo</label><div class="inp-unit"><input type="number" inputmode="numeric" name="ckhr" min="30" max="120" value="${entry?.hr ?? ''}" placeholder="—"><span>ppm</span></div></div>
    <div class="ck-row"><label class="lbl">Sueño</label>${chips('sleep', SLEEP)}</div>
    <div class="ck-row"><label class="lbl">Piernas</label>${chips('legs', LEGS)}</div>
    <button class="btn wide" data-checkin-save>Guardar</button>
    <p class="muted small">Mídete el pulso nada más despertar. Con estos datos MyBike detecta la fatiga antes.</p></div>`;
}

export function adaptCards(plan, profile) {
  const A = plan.adapt ?? {}, explain = profile.answers.explain !== false;
  const props = (A.proposals ?? []).map(p => `<div class="card hint adapt">
      <h2>${p.title}</h2><p>${p.text}</p>
      <div class="actions"><button class="btn small-btn" data-prop="${p.key}" data-opt="yes">${p.accept}</button>
      ${p.kind === 'ftp' ? `<button class="btn ghost small-btn" data-prop="${p.key}" data-opt="test">Hacer un test</button>` : ''}
      <button class="btn ghost small-btn" data-prop="${p.key}" data-opt="no">Ahora no</button></div></div>`).join('');
  const news = (A.log ?? []).filter(l => !l.seen).map(l => `<div class="card adapt">
      <p class="kicker">Tu plan ha cambiado</p><h2>${l.title}</h2>${explain ? `<p>${l.text}</p>` : ''}
      <div class="actions">${l.undoable && !l.undone ? `<button class="btn ghost small-btn" data-undo="${l.key}">Deshacer</button>` : ''}
      <button class="btn small-btn" data-seen="${l.key}">Entendido</button></div></div>`).join('');
  return props + news;
}

// Historial de cambios (pestaña Ajustar).
export function historyList(plan) {
  const log = plan.adapt?.log ?? [];
  if (!log.length) return '<p class="muted">Aún no ha habido cambios automáticos. Cuando falles una sesión, acumules fatiga o progreses, aquí verás qué se ha cambiado y por qué.</p>';
  return log.map(l => `<div class="card${l.undone ? ' undone' : ''}">
    <span class="muted small">${fmtDate(l.at, { day: 'numeric', month: 'short' })}${l.undone ? ' · deshecho' : ''}</span>
    <h2>${l.title}</h2><p>${l.text}</p>
    ${l.undoable && !l.undone ? `<button class="btn ghost small-btn" data-undo="${l.key}">Deshacer</button>` : ''}</div>`).join('');
}

// ---------- Frases del chat sobre cómo se encuentra el ciclista ----------
export function feelingChange(text, plan) {
  const t = ' ' + text.toLowerCase() + ' ', d = todayISO();
  const ss = allSessions(plan), ws = wsOf(d);
  if (/(enferm|resfriad|gripe|fiebre|lesi[oó]n|lesionad|me duele|dolor)/.test(t)) {
    const days = [0, 1, 2].map(k => addD(d, k));
    return { key: `sick:${d}`, title: 'Descanso por salud',
      text: `Quito las sesiones de ${days.map(wd).join(', ')} y la semana se aligera. Vuelve poco a poco y, si el dolor o la fiebre siguen, consulta a un médico antes de entrenar.`,
      mods: [...days.map(x => ({ kind: 'recovery', week: wsOf(x), dates: [x], drop: true })), { kind: 'soften', week: ws, f: 0.6, maxKeys: 0 }] };
  }
  if (/(cansad|reventad|fatigad|agotad|sin fuerzas|muert[oa]|fundid|no tengo piernas|piernas cargadas)/.test(t)) {
    const hard = [d, addD(d, 1)].filter(x => ss.some(s => s.date === x && isHardId(s.id) && s.id !== 'event'));
    return { key: `tired:${d}`, title: 'Semana más suave',
      text: `Bajo la carga de lo que queda de semana (un 30 % menos y una sola sesión exigente)${hard.length ? ` y cambio ${hard.map(x => `lo del ${wd(x)}`).join(' y ')} por recuperación` : ''}. Si mañana sigues igual, dímelo y descansamos.`,
      mods: [{ kind: 'soften', week: ws, f: 0.7, maxKeys: 1 }, ...[d, addD(d, 1)].map(x => ({ kind: 'recovery', week: wsOf(x), dates: [x] }))] };
  }
  return null;
}
export const sessionNote = (plan, s) => s.adapted ? plan.adapt?.log.find(l => l.key === s.adapted) : null;
