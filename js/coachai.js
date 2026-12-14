// Entrenador con IA (fase 6): chat con los datos reales, cambios en lenguaje natural y resumen semanal.
// Usa la API gratuita de Gemini con una clave que solo se guarda en este dispositivo.
import * as store from './store.js';
import { WORKOUTS, buildSession, metrics } from './workouts.js';
import { loadSeries } from './analysis.js';
import { availOf } from './profile.js';
import { weekStartOf, PHASES, DAY_KEYS } from './plan.js';
import { todayISO, fmtDate, hm } from './ui.js';
import { getWellness, forecast, applyChange } from './adapt.js';
import { statusOf } from './progress.js';

const API = 'https://generativelanguage.googleapis.com/v1beta';
export const getKey = async () => (await store.get('aiKey')) || null;
export const setKey = async k => { await store.set('aiKey', k || ''); await store.del('aiModel'); };

const addD = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const wsOf = d => weekStartOf(new Date(d + 'T12:00:00'));
const dIdx = d => (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7;
const isoOk = d => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '');
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
// Texto de la IA → HTML sencillo (negritas y saltos de línea).
export const toHtml = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^\s*[-*] /gm, '• ').replace(/\n/g, '<br>');

// Elige el modelo "flash" más reciente disponible para la clave (se guarda 7 días).
// Modelos "flash" disponibles para la clave, primero los estables (se guardan 7 días). Si uno falla se prueba el siguiente.
async function models(key) {
  const c = await store.get('aiModel');
  if (c?.list && Date.now() - c.at < 7 * 864e5) return c.list;
  let list = [];
  try {
    const r = await fetch(`${API}/models?pageSize=200`, { headers: { 'x-goog-api-key': key }, signal: timeout(8000) });
    if (r.status === 400 || r.status === 403) throw new Error('La clave de la IA no es válida.');
    list = ((await r.json()).models ?? []).filter(m => (m.supportedGenerationMethods ?? []).includes('generateContent')
      && /flash/.test(m.name) && !/lite|image|tts|audio|live|thinking|exp|embed|8b|computer|robotics/.test(m.name)).map(m => m.name);
    const ver = n => parseFloat(n.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0) - (/preview|-\d{2}-\d{4}|-\d{3}$/.test(n) ? 10 : 0);
    list.sort((a, b) => ver(b) - ver(a));
  } catch (e) { if (/clave/.test(e.message)) throw e; }
  list = [...new Set([...list.slice(0, 3), 'models/gemini-flash-latest', 'models/gemini-2.5-flash'])];
  await store.set('aiModel', { list, at: Date.now() });
  return list;
}
// Tiempo límite de una petición (AbortSignal.timeout no existe en iOS antiguos).
const timeout = ms => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; };
async function gemini(key, system, contents, schema) {
  const list = await models(key);
  const deadline = Date.now() + 40000;   // como mucho 40 s en total
  let last = '';
  models: for (const m of list.slice(0, 3)) for (let k = 0; k < 2; k++) {
    if (Date.now() > deadline - 3000) break models;
    let r;
    try {
      r = await fetch(`${API}/${m}:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents,
          // Gemini 3.x piensa a nivel medio por defecto (lento con tantos datos): se le pide pensar poco y no se toca la temperatura.
          generationConfig: { ...(/gemini-[3-9]/.test(m) ? { thinkingConfig: { thinkingLevel: 'low' } }
            : { temperature: 0.4, ...(/2\.5-flash/.test(m) ? { thinkingConfig: { thinkingBudget: 0 } } : {}) }),
            ...(schema ? { responseMimeType: 'application/json', responseSchema: schema } : {}) } }),
        signal: timeout(Math.max(3000, Math.min(25000, deadline - Date.now()))) });
    } catch (e) { last = /abort|timeout/i.test(e.name + e.message) ? 'tarda demasiado' : 'sin conexión'; break; }
    if (r.ok) {
      if (list[0] !== m) await store.set('aiModel', { list: [m, ...list.filter(x => x !== m)], at: Date.now() });
      const txt = (await r.json()).candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text ?? '').join('') ?? '';
      if (!schema) return txt.trim();
      try { return JSON.parse(txt); } catch { return { reply: txt, actions: [] }; }
    }
    const t = (await r.text().catch(() => '')).slice(0, 300);
    if (r.status === 400 || r.status === 403) {
      if (/API key|API_KEY|PERMISSION|permission/.test(t) && !/model/i.test(t)) throw new Error('La clave de la IA no es válida.');
      last = `${r.status} ${t.match(/"message":\s*"([^"]{0,120})/)?.[1] ?? ''}`; break;       // este modelo no admite la petición: el siguiente
    }
    if (r.status === 429) { last = '429'; break; }
    last = `${r.status}`;
    if (r.status === 404) break;                     // modelo retirado
    if (k) break; await new Promise(ok => setTimeout(ok, 800));   // 500/503: saturado, se reintenta una vez
  }
  if (last === '429') throw new Error('Has llegado al límite gratuito de la IA por ahora. Prueba en un rato.');
  await store.del('aiModel');
  throw new Error(`La IA no responde ahora mismo (${last || 'error'}).`);
}

// ---------- Contexto: los datos reales del ciclista, resumidos ----------
export async function context(profile) {
  const plan = await store.get('plan'), acts = (await store.get('activities')) ?? [], well = await getWellness(), t = todayISO();
  const a = profile.answers, s = loadSeries(acts, 60).at(-1), fc = plan ? forecast(plan, acts) : null;
  const ses = x => ({ fecha: x.date, dia: fmtDate(x.date, { weekday: 'long' }), sesion: WORKOUTS[x.id]?.name, id: x.id, min: metrics(buildSession(x.id, x.min)).min,
    tss: metrics(buildSession(x.id, x.min)).tss, ...(x.date < t ? { estado: { done: 'hecha', partial: 'parcial', missed: 'no hecha' }[statusOf(x, acts)] ?? null } : {}) });
  const weeks = (plan?.weeks ?? []).filter(w => w.start >= addD(wsOf(t), -7) && w.start <= addD(wsOf(t), 14)).map(w => ({
    semana: w.n, inicio: w.start, fase: PHASES[w.phase], descarga: w.recovery, ajustada: w.adjusted || w.softened, sesiones: w.sessions.map(ses) }));
  return {
    hoy: `${t} (${fmtDate(t, { weekday: 'long' })})`,
    ciclista: { edad: +a.age || null, peso: +a.weight || null, ftp: profile.ftp, ftpEstimado: profile.ftpEstimated, fcMax: profile.hrMax, fcReposo: profile.hrRest,
      precision: ['', 'sensaciones (RPE)', 'pulso', 'potencia'][profile.level], horasSemana: +a.hours || null },
    objetivo: a.goal === 'event' ? { tipo: 'evento', nombre: a.eventName, fecha: a.eventDate, km: +a.eventKm, desnivel: +a.eventElev } : { tipo: a.goal },
    disponibilidadHabitual: Object.fromEntries(DAY_KEYS.map((d, i) => [d, availOf(a)[i]])),
    diaSalidaLarga: a.longDay, estiloPlan: a.planStyle,
    planSemanas: plan?.weeks.length, inicioPlan: plan?.start, semanas: weeks,
    carga: s ? { forma: Math.round(s.ctl), fatiga: Math.round(s.atl), frescura: Math.round(s.tsb) } : null,
    prevision: fc ? { fecha: fc.date, forma: fc.ctl, frescura: fc.tsb, valoracion: fc.label } : null,
    entrenos14dias: acts.filter(x => x.date >= addD(t, -14)).map(x => ({ fecha: x.date, min: x.min, km: x.distKm, desnivel: x.elev, tss: x.tss, IF: x.IF, rpe: x.rpe, np: x.np, notas: x.notes || undefined })),
    sensaciones7dias: Object.entries(well).filter(([d]) => d >= addD(t, -7)).map(([d, v]) => ({ fecha: d, ...v })),
    cambiosRecientes: (plan?.adapt?.log ?? []).slice(0, 5).map(l => ({ fecha: l.at, cambio: l.title, deshecho: !!l.undone }))
  };
}

const SYSTEM = `Eres el entrenador de ciclismo de la app MyBike. Hablas en castellano de España, cercano y directo, como un buen entrenador.
Respondes con los datos reales del ciclista que van abajo (JSON). No inventes datos que no estén ahí; si algo no lo sabes, dilo.
Respuestas breves (máximo 120 palabras salvo que pidan detalle), sin tablas. Puedes usar **negritas** y listas con guiones.
Conceptos: forma = CTL, fatiga = ATL, frescura = TSB (entre +5 y +25 es ideal el día del evento; por debajo de -30, riesgo de sobrecarga).
Seguridad: si el ciclista habla de dolor, lesión, fiebre, mareos o síntomas en el pecho, recomienda parar y consultar a un médico.

Puedes cambiar el plan con "actions" (solo si el ciclista lo pide o lo acepta claramente; si dudas, pregunta y no cambies nada):
- unavailable {from, to}: no puede entrenar esos días (viaje, trabajo). Fechas AAAA-MM-DD.
- availability {week_start, minutes[7]}: minutos disponibles de lunes a domingo de una semana (week_start es lunes).
- rest {dates}: descanso total esos días.
- soften {week_start, factor 0.6-0.9}: semana más suave (menos carga y una sola sesión exigente).
- move {from, to}: mover la sesión de un día a otro de la misma semana.
- scale {week_start, to?, factor 0.85-1.1}: subir o bajar la carga desde esa semana (hasta la semana de "to" si se indica; si no, en adelante).
Nunca cambies días pasados. Cada acción lleva "summary": una frase en castellano que explique el cambio.
Tras aplicarse, el plan se reparte solo (las sesiones clave tienen prioridad). En "reply" cuenta qué vas a cambiar y por qué.`;

const SCHEMA = { type: 'OBJECT', properties: {
  reply: { type: 'STRING' },
  actions: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
    type: { type: 'STRING', enum: ['unavailable', 'availability', 'rest', 'soften', 'move', 'scale'] },
    from: { type: 'STRING' }, to: { type: 'STRING' }, week_start: { type: 'STRING' },
    minutes: { type: 'ARRAY', items: { type: 'INTEGER' } }, dates: { type: 'ARRAY', items: { type: 'STRING' } },
    factor: { type: 'NUMBER' }, summary: { type: 'STRING' } }, required: ['type', 'summary'] } } },
  required: ['reply', 'actions'] };

// Convierte las acciones de la IA en un cambio del plan (validado). Devuelve null si no hay nada aplicable.
export function toChange(actions, plan, profile) {
  const t = todayISO(), mods = [], overrides = {}, texts = [];
  const inPlan = d => isoOk(d) && d >= t && plan.weeks.some(w => w.start <= d && d < addD(w.start, 7));
  const base = ws => [...(overrides[ws] ?? plan.overrides?.[ws] ?? availOf(profile.answers))];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, +v || 1));
  for (const x of actions ?? []) {
    let ok = false;
    if (x.type === 'unavailable' && isoOk(x.from)) {
      const to = isoOk(x.to) ? x.to : x.from;
      for (let d = x.from < t ? t : x.from, k = 0; d <= to && k < 60; d = addD(d, 1), k++) {
        if (!inPlan(d)) continue;
        const ws = wsOf(d), av = base(ws); av[dIdx(d)] = 0; overrides[ws] = av; ok = true;
      }
    } else if (x.type === 'availability' && inPlan(x.week_start) && Array.isArray(x.minutes) && x.minutes.length === 7) {
      const ws = wsOf(x.week_start), av = x.minutes.map(m => Math.max(0, Math.min(600, Math.round(+m || 0))));
      // Los días ya pasados de la semana no cambian.
      overrides[ws] = av.map((m, i) => addD(ws, i) < t ? base(ws)[i] : m); ok = true;
    } else if (x.type === 'rest' && Array.isArray(x.dates)) {
      for (const d of x.dates.filter(inPlan)) { mods.push({ kind: 'recovery', week: wsOf(d), dates: [d], drop: true }); ok = true; }
    } else if (x.type === 'soften' && isoOk(x.week_start) && wsOf(x.week_start) >= wsOf(t) && plan.weeks.some(w => w.start === wsOf(x.week_start))) {
      mods.push({ kind: 'soften', week: wsOf(x.week_start), f: clamp(x.factor ?? 0.75, 0.6, 0.9), maxKeys: 1 }); ok = true;
    } else if (x.type === 'move' && inPlan(x.from) && inPlan(x.to) && wsOf(x.from) === wsOf(x.to)) {
      const s = plan.weeks.flatMap(w => w.sessions).find(q => q.date === x.from);
      if (s && s.id !== 'event') { mods.push({ kind: 'swap', week: wsOf(x.from), from: x.from, to: x.to, id: s.id }); ok = true; }
    } else if (x.type === 'scale' && isoOk(x.week_start)) {
      const ws = wsOf(x.week_start < t ? t : x.week_start);
      mods.push({ kind: 'scale', from: ws, ...(isoOk(x.to) ? { until: wsOf(x.to) } : {}), f: clamp(x.factor, 0.85, 1.1), at: t }); ok = true;
    }
    if (ok) texts.push(x.summary);
  }
  if (!mods.length && !Object.keys(overrides).length) return null;
  return { key: `ai:${Date.now()}`, title: 'Cambio pedido al entrenador', text: texts.join(' '), mods, overrides: Object.keys(overrides).length ? overrides : null };
}

// Pregunta al entrenador. history: [{ from: 'me'|'bot', text }]. Devuelve { html, changed }.
export async function ask(profile, history) {
  const key = await getKey();
  if (!key) throw new Error('sin clave');
  const ctx = await context(profile);
  // Turnos alternos usuario/modelo (los mensajes seguidos del mismo lado se unen) y siempre empezando por el usuario.
  const contents = [];
  for (const m of history.slice(-12)) {
    const role = m.from === 'me' ? 'user' : 'model', last = contents.at(-1);
    if (!last && role === 'model') continue;
    if (last?.role === role) last.parts[0].text += '\n' + m.text; else contents.push({ role, parts: [{ text: m.text }] });
  }
  const out = await gemini(key, `${SYSTEM}\n\nDATOS DEL CICLISTA:\n${JSON.stringify(ctx)}`, contents, SCHEMA);
  let changed = null;
  if (out.actions?.length) {
    const plan = await store.get('plan');
    const ch = toChange(out.actions, plan, profile);
    if (ch) { await applyChange(profile, ch); changed = ch; }
  }
  return { text: out.reply ?? '', changed };
}

// ---------- Resumen semanal ----------
// Datos de la semana pasada (o de la que empieza en ws) y de la siguiente.
export async function weekStats(ws) {
  const plan = await store.get('plan'), acts = (await store.get('activities')) ?? [];
  const w = plan?.weeks.find(x => x.start === ws);
  if (!w) return null;
  const we = addD(ws, 6), mine = acts.filter(a => a.date >= ws && a.date <= we);
  const st = w.sessions.filter(s => s.id !== 'event').map(s => statusOf(s, acts));
  const sum = (l, f) => l.reduce((t, x) => t + (f(x) ?? 0), 0);
  const series = loadSeries(acts, 120), at = d => series.find(x => x.date === d) ?? series.at(-1);
  const next = plan.weeks.find(x => x.start === addD(ws, 7));
  return {
    semana: w.n, fase: PHASES[w.phase], inicio: ws,
    planificado: { sesiones: w.sessions.length, min: sum(w.sessions, s => metrics(buildSession(s.id, s.min)).min), tss: sum(w.sessions, s => metrics(buildSession(s.id, s.min)).tss) },
    hecho: { salidas: mine.length, min: sum(mine, a => a.min), tss: sum(mine, a => a.tss), km: Math.round(sum(mine, a => a.distKm)), rpeMedio: mine.filter(a => a.rpe).length ? +(sum(mine, a => a.rpe) / mine.filter(a => a.rpe).length).toFixed(1) : null },
    cumplimiento: { hechas: st.filter(x => x === 'done').length, parciales: st.filter(x => x === 'partial').length, falladas: st.filter(x => x === 'missed').length },
    forma: { inicio: Math.round(at(addD(ws, -1)).ctl), fin: Math.round(at(we).ctl) }, frescuraFin: Math.round(at(we).tsb),
    siguiente: next ? { fase: PHASES[next.phase], descarga: next.recovery, sesiones: next.sessions.map(s => `${fmtDate(s.date, { weekday: 'long' })}: ${WORKOUTS[s.id].name} ${hm(s.min)}`) } : null
  };
}

const plainSummary = s => [
  `**Semana ${s.semana} (${s.fase.toLowerCase()})**: ${s.cumplimiento.hechas} de ${s.planificado.sesiones} sesiones hechas${s.cumplimiento.parciales ? `, ${s.cumplimiento.parciales} a medias` : ''}${s.cumplimiento.falladas ? ` y ${s.cumplimiento.falladas} sin hacer` : ''}.`,
  `Hiciste ${hm(s.hecho.min)} (TSS ${s.hecho.tss}) de ${hm(s.planificado.min)} previstos (TSS ${s.planificado.tss}).`,
  `Forma de ${s.forma.inicio} a ${s.forma.fin}; frescura al acabar: ${s.frescuraFin}.`,
  s.siguiente ? `**Esta semana**: ${s.siguiente.fase.toLowerCase()}${s.siguiente.descarga ? ' (descarga)' : ''}, ${s.siguiente.sesiones.length} sesiones.` : ''
].filter(Boolean).join('\n');

// Resumen de la semana anterior a hoy. Con clave, lo redacta la IA; si no, un resumen con los números.
export async function weeklySummary(profile, force = false) {
  const ws = addD(wsOf(todayISO()), -7);
  const cached = await store.get('weekly');
  if (cached?.week === ws && !force) return cached;
  const s = await weekStats(ws);
  if (!s) return null;
  let text = plainSummary(s), ai = false;
  const key = await getKey();
  if (key) try {
    const ctx = await context(profile);
    text = await gemini(key, `${SYSTEM}\n\nDATOS DEL CICLISTA:\n${JSON.stringify(ctx)}`, [{ role: 'user', parts: [{ text:
      `Hazme el resumen de la semana pasada con estos datos: ${JSON.stringify(s)}. Tres partes cortas con negritas: **Lo que ha ido bien**, **Qué ajustar** y **Esta semana** (qué toca y en qué fijarme). Máximo 130 palabras.` }] }]);
    ai = true;
  } catch {}
  const out = { week: ws, text, ai, at: Date.now(), seen: false };
  await store.set('weekly', out);
  return out;
}
