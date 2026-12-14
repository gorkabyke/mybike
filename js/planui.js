// Pantallas del plan: Hoy, Plan (semanas) y detalle de sesión.
import * as store from './store.js';
import { show, fmtDate, todayISO, hm } from './ui.js';
import { WORKOUTS, KINDS, buildSession, metrics, target, zoneOf, ZONE_COLORS } from './workouts.js';
import { generatePlan, PHASES, DAY_KEYS, weekStartOf } from './plan.js';
import { parse, parseRange } from './chat.js';
import { availOf } from './profile.js';
import { getActivities, statusOf, statusBadge, logActivity, saveActivities } from './progress.js';
import { rpeTSS } from './analysis.js';
import { exportSession } from './export.js';
import { routesScreen } from './routes.js';
import { getKey, setKey, ask, toHtml, weeklySummary } from './coachai.js';
import { runAdapt, adaptCards, checkinCard, getWellness, saveWellness, undoChange, markSeen, answerProposal, historyList, feelingChange, applyChange, sessionNote, forecast } from './adapt.js';

const W = id => WORKOUTS[id];
const kindDot = id => `<i class="dot" style="background:${KINDS[W(id).kind].color}"></i>`;

// mode: undefined = crear si no existe · 'fresh' = plan nuevo · 'update' = regenerar desde hoy conservando pasado y ajustes.
export async function ensurePlan(profile, mode) {
  let plan = await store.get('plan');
  if (!plan || mode === 'fresh') plan = generatePlan(profile);
  else if (mode === 'update') plan = generatePlan(profile, new Date(), plan);
  else return plan;
  await store.set('plan', plan);
  return plan;
}

const allSessions = plan => plan.weeks.flatMap(w => w.sessions.map(s => ({ ...s, week: w })));

function sessionCard(s, p, big = false, acts = []) {
  const m = metrics(buildSession(s.id, s.min));
  return `<button class="card session${big ? ' big' : ''}" data-session="${s.date}">
    <span class="muted small">${fmtDate(s.date, { weekday: 'long', day: 'numeric', month: 'short' })}${s.indoor ? ' · rodillo' : ''}</span>
    <b>${kindDot(s.id)}${W(s.id).name}</b>${statusBadge(statusOf(s, acts))}${s.adapted ? '<span class="st adj">↻ Ajustada</span>' : ''}
    <span class="muted">${hm(m.min)} · TSS ${m.tss} · IF ${m.IF.toFixed(2)}</span>
    ${big ? chart(buildSession(s.id, s.min)) : ''}
  </button>`;
}

// Gráfico del entreno: barras por bloque, altura = intensidad, color = zona.
function chart(blocks) {
  const total = blocks.reduce((t, b) => t + b.min, 0), top = Math.max(130, ...blocks.map(b => Math.max(b.pct, b.to ?? 0)));
  let x = 0;
  const bars = blocks.map(b => {
    const w = b.min / total * 300, y1 = 80 - b.pct / top * 76, y2 = 80 - (b.to ?? b.pct) / top * 76;
    const s = `<path d="M${x.toFixed(2)} 80V${y1.toFixed(1)}L${(x + w).toFixed(2)} ${y2.toFixed(1)}V80Z" fill="${ZONE_COLORS[zoneOf(Math.max(b.pct, b.to ?? 0))]}"/>`;
    x += w; return s;
  }).join('');
  const ftpY = 80 - 100 / top * 76;
  return `<svg class="chart" viewBox="0 0 300 82" preserveAspectRatio="none">${bars}<line x1="0" x2="300" y1="${ftpY}" y2="${ftpY}" class="ftpline"/></svg>`;
}

export async function today(profile, ckOpen = false) {
  await ensurePlan(profile);
  const plan = await runAdapt(profile);
  const acts = await getActivities();
  const t = todayISO();
  const well = await getWellness();
  const weekly = await store.get('weekly'), lastWs = addDaysISO(weekStartOf(new Date()), -7);
  // El lunes (o el primer día que abras la app de la semana) se prepara el resumen de la semana pasada.
  if (weekly?.week !== lastWs && plan.weeks.some(w => w.start === lastWs) && !today.busy) {
    today.busy = true;
    weeklySummary(profile).then(w => { today.busy = false; if (w && document.querySelector('.tabbar [data-tab=today].on')) today(profile); }).catch(() => { today.busy = false; });
  }
  const ss = allSessions(plan);
  // Salida de Strava de los últimos días sin sensaciones: se pregunta (afina la carga y la adaptación del plan).
  const ask = acts.filter(a => a.source === 'strava' && !a.rpe && !a.rpeSkip && a.date >= addDaysISO(t, -6)).sort((a, b) => b.date.localeCompare(a.date))[0];
  const todays = ss.filter(s => s.date === t);
  const next = ss.find(s => s.date > t);
  const week = plan.weeks.find(w => w.start <= t && t < addDaysISO(w.start, 7));
  const head = t < plan.start
    ? `<div class="card hint">Tu plan empieza el ${fmtDate(plan.start, { weekday: 'long', day: 'numeric', month: 'long' })}.</div>`
    : week ? `<p class="muted">Semana ${week.n} de ${plan.weeks.length} · ${PHASES[week.phase]}${week.recovery ? ' · descarga' : ''}</p>` : '';
  show(`<section>
      <p class="kicker">Hoy</p>
      <h1>${fmtDate(t, { weekday: 'long', day: 'numeric', month: 'long' })}</h1>
      ${head}
      ${weekly && weekly.week === lastWs && !weekly.seen ? `<div class="card adapt"><p class="kicker">Resumen de la semana pasada</p>${toHtml(weekly.text)}
        <div class="actions"><button class="btn small-btn" data-wseen>Entendido</button></div></div>` : ''}
      ${adaptCards(plan, profile)}
      ${todays.length ? todays.map(s => sessionCard(s, profile, true, acts)).join('') : '<div class="card"><b>Día de descanso</b><p class="muted">Descansar también es entrenar: aquí se asimila el trabajo.</p></div>'}
      ${ask ? rpeAsk(ask, t) : ''}
      ${checkinCard(well[t], ckOpen)}
      <div class="actions"><button class="btn ghost" data-route>Crear ruta</button><button class="btn ghost" data-log>Registrar entreno</button></div>
      ${next ? `<h2 class="sec">Próxima sesión</h2>${sessionCard(next, profile, false, acts)}` : ''}
    </section>`, async e => {
    const ar = e.target.closest('[data-arpe]');
    if (ar || e.target.closest('[data-askip]')) {
      const a = acts.find(x => x.id === ask.id);
      if (ar) { a.rpe = +ar.dataset.arpe; if (a.loadBy === 'sensaciones' || a.loadBy === 'estimación') { a.tss = rpeTSS(a.min, a.rpe); a.loadBy = 'sensaciones'; } }
      else a.rpeSkip = true;
      await saveActivities(acts); return today(profile);
    }
    const ck = e.target.closest('[data-ck]');
    if (ck) { ck.parentElement.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === ck)); return; }
    if (e.target.closest('[data-checkin-open]')) return today(profile, true);
    if (e.target.closest('[data-checkin-save]')) {
      const hr = +document.querySelector('[name=ckhr]').value || null;
      const pick = k => document.querySelector(`[data-ck="${k}"].on`)?.dataset.v ?? null;
      await saveWellness(t, { hr, sleep: pick('sleep'), legs: pick('legs') });
      return today(profile);
    }
    const un = e.target.closest('[data-undo]');
    if (un) return today(await undoChange(profile, un.dataset.undo));
    if (e.target.closest('[data-wseen]')) { await store.set('weekly', { ...weekly, seen: true }); return today(profile); }
    const sn = e.target.closest('[data-seen]');
    if (sn) { await markSeen(sn.dataset.seen); return today(profile); }
    const pr = e.target.closest('[data-prop]');
    if (pr) return today(await answerProposal(profile, pr.dataset.prop, pr.dataset.opt));
    if (e.target.closest('[data-log]')) return logActivity(profile, t, () => today(profile));
    if (e.target.closest('[data-route]')) return routesScreen(profile, todays.find(s => !s.indoor) ?? null, () => today(profile));
    openSession(e, profile, () => today(profile));
  }, 'today');
}

const weekDates = start => Array.from({ length: 7 }, (_, i) => addDaysISO(start, i));
const isHard = id => ['tempo', 'thr', 'hi', 'test'].includes(WORKOUTS[id].kind) || id.startsWith('long');

// Mueve una sesión dentro de su semana (intercambia si el destino está ocupado) y avisa si quedan dos días duros seguidos.
async function moveSession(from, to) {
  const plan = await store.get('plan');
  const wk = plan.weeks.find(w => w.sessions.some(x => x.date === from));
  const a = wk.sessions.find(x => x.date === from), b = wk.sessions.find(x => x.date === to);
  a.date = to; if (b) b.date = from;
  // Se guarda como ajuste para que sobreviva si la semana se vuelve a generar.
  plan.adapt ??= {}; plan.adapt.mods ??= [];
  plan.adapt.mods.push({ kind: 'swap', week: wk.start, from, to, id: a.id, key: `swap:${Date.now()}` });
  wk.sessions.sort((x, y) => x.date.localeCompare(y.date));
  await store.set('plan', plan);
  const hard = wk.sessions.filter(x => isHard(x.id)).map(x => x.date);
  const pair = hard.find(d => hard.includes(addDaysISO(d, 1)));
  return pair ? `Aviso: el ${fmtDate(pair, { weekday: 'long' })} y el día siguiente quedan dos sesiones exigentes seguidas. Si puedes, deja un día suave entre ellas.` : null;
}

function rpeAsk(a, t) {
  const when = a.date === t ? 'hoy' : a.date === addDaysISO(t, -1) ? 'ayer' : fmtDate(a.date, { weekday: 'long' });
  return `<div class="card hint"><h2>¿Qué tal fue tu salida de ${when}?</h2>
    <p class="muted small">${escH(a.name)} · ${hm(a.min)}${a.distKm ? ` · ${a.distKm} km` : ''}. Con tu nota afino la carga y el plan.</p>
    <div class="chips rpe">${Array.from({ length: 10 }, (_, i) => `<button type="button" class="chip" data-arpe="${i + 1}">${i + 1}</button>`).join('')}</div>
    <p class="muted small">1 = paseo · 5 = exigente pero cómodo · 10 = máximo</p>
    <div class="actions"><button class="btn ghost small-btn" data-askip>Ahora no</button></div></div>`;
}
const addDaysISO = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

function openSession(e, profile, back) {
  const b = e.target.closest('[data-session]');
  if (b) sessionDetail(b.dataset.session, profile, back);
}

export async function planView(profile, weekIdx) {
  const plan = await ensurePlan(profile);
  const acts = await getActivities();
  const t = todayISO();
  if (weekIdx == null) weekIdx = Math.max(0, plan.weeks.findIndex(w => t < addDaysISO(w.start, 7)));
  const w = plan.weeks[weekIdx];
  const totals = w.sessions.reduce((acc, s) => { const m = metrics(buildSession(s.id, s.min)); acc.min += m.min; acc.tss += m.tss; return acc; }, { min: 0, tss: 0 });
  const bars = plan.weeks.map((x, i) => {
    const tss = x.sessions.reduce((s, y) => s + (y.id === 'event' ? 0 : metrics(buildSession(y.id, y.min)).tss), 0);
    return { i, tss, phase: x.phase };
  });
  const maxT = Math.max(...bars.map(b => b.tss));
  const fc = plan.goal === 'event' ? forecast(plan, acts) : null;
  show(`<section>
      <p class="kicker">Plan</p>
      <h1>${plan.goal === 'event' ? 'Hacia tu evento' : 'Tu plan'}</h1>
      ${fc?.event ? `<p class="muted small">Previsión para el ${fmtDate(fc.date, { day: 'numeric', month: 'long' })}: forma ${fc.ctl} · frescura ${fc.tsb > 0 ? '+' : ''}${fc.tsb} (${fc.label.split(':')[0].toLowerCase()}).</p>` : ''}
      <div class="seg"><button class="on">Semana</button><button data-month>Mes</button></div>
      <div class="loadbars">${bars.map(b => `<button data-week="${b.i}" class="${b.i === weekIdx ? 'on' : ''} ph-${b.phase}" style="height:${Math.max(8, b.tss / maxT * 56)}px" aria-label="Semana ${b.i + 1}"></button>`).join('')}</div>
      <div class="weeknav">
        <button class="btn ghost" data-week="${weekIdx - 1}" ${weekIdx === 0 ? 'disabled' : ''}>‹</button>
        <div><b>Semana ${w.n} · ${PHASES[w.phase]}${w.recovery ? ' (descarga)' : ''}${w.adjusted ? ' · ajustada' : ''}${w.softened ? ' · suavizada' : ''}</b>
          <span class="muted small">${fmtDate(w.start, { day: 'numeric', month: 'short' })} · ${hm(totals.min)} · TSS ${totals.tss}</span></div>
        <button class="btn ghost" data-week="${weekIdx + 1}" ${weekIdx === plan.weeks.length - 1 ? 'disabled' : ''}>›</button>
      </div>
      ${w.sessions.map(s => sessionCard(s, profile, false, acts)).join('')}
      <button class="btn ghost wide" data-regen>Regenerar el plan</button>
      <p class="muted center small">Se crea de nuevo a partir de tu perfil actual.</p>
    </section>`, async e => {
    if (e.target.closest('[data-month]')) return monthView(profile, w.start.slice(0, 7));
    const wk = e.target.closest('[data-week]');
    if (wk && !wk.disabled) return planView(profile, +wk.dataset.week);
    if (e.target.closest('[data-regen]')) {
      if (!confirm('¿Regenerar el plan desde tu perfil actual? Se sustituirá el plan de ahora.')) return;
      await ensurePlan(profile, 'fresh');
      return planView(profile);
    }
    openSession(e, profile, () => planView(profile, weekIdx));
  }, 'plan');
}

export async function sessionDetail(date, profile, back) {
  const plan = await store.get('plan');
  const s = allSessions(plan).find(x => x.date === date);
  const w = W(s.id), blocks = buildSession(s.id, s.min), m = metrics(blocks);
  // Agrupa bloques consecutivos iguales para la lista (p. ej. las series).
  const rows = [];
  for (const b of blocks) {
    const last = rows.at(-1);
    if (last && last.label === b.label && last.min === b.min && last.pct === b.pct && !b.to) last.n++;
    else rows.push({ ...b, n: 1 });
  }
  show(`<section>
      <button class="back" data-back>‹ Volver</button>
      <p class="kicker">${KINDS[w.kind].name}</p>
      <h1>${w.name}</h1>
      <p class="muted">${fmtDate(s.date, { weekday: 'long', day: 'numeric', month: 'long' })}${s.indoor ? ' · rodillo' : ''} ${statusBadge(statusOf(s, await getActivities()))}</p>
      ${sessionNote(plan, s) ? `<div class="card hint"><b>${sessionNote(plan, s).title}.</b> ${sessionNote(plan, s).text}</div>` : ''}
      <div class="grid three">
        <div class="card stat"><span>Duración</span><b>${hm(m.min)}</b></div>
        <div class="card stat"><span>TSS</span><b>${m.tss}</b></div>
        <div class="card stat"><span>IF</span><b>${m.IF.toFixed(2)}</b></div>
      </div>
      <div class="card">${chart(blocks)}</div>
      <div class="card"><h2>Objetivo</h2><p>${w.purpose}</p></div>
      <div class="card"><h2>Bloques</h2><table class="zones"><tbody>${rows.map(r => `
        <tr><td class="zid" style="color:${ZONE_COLORS[zoneOf(Math.max(r.pct, r.to ?? 0))]}">Z${zoneOf(Math.max(r.pct, r.to ?? 0)) + 1}</td>
        <td>${r.n > 1 ? `${r.n} × ` : ''}${r.min < 1 ? `${Math.round(r.min * 60)} s` : hm(Math.round(r.min))} · ${r.label}</td>
        <td class="num">${target(r, profile)}</td></tr>`).join('')}</tbody></table></div>
      <div class="card"><h2>Consejos</h2><p>${w.tips}</p></div>
      ${!s.indoor && s.id !== 'event' ? '<button class="btn wide" data-route>Crear ruta para esta sesión</button>' : ''}
      ${s.date <= todayISO() ? '<button class="btn ghost wide" data-log>Registrar este entreno</button>' : ''}
      ${s.id !== 'event' ? `<div class="card"><h2>Mover a otro día de la semana</h2><div class="chips">${weekDates(s.week.start).map(d =>
        `<button class="chip${d === s.date ? ' on' : ''}" data-move="${d}">${fmtDate(d, { weekday: 'short', day: 'numeric' })}</button>`).join('')}</div>
        <p class="muted small">Si ese día ya tiene sesión, se intercambian.</p></div>
      <div class="actions"><button class="btn ghost" data-exp="fit">Exportar .FIT</button><button class="btn ghost" data-exp="zwo">Exportar .ZWO</button></div>
      <p class="muted center small">.FIT: entreno estructurado para Garmin o Wahoo · .ZWO: Zwift, MyWhoosh y otras apps de rodillo</p>` : ''}
    </section>`, async e => {
    if (e.target.closest('[data-back]')) return back();
    if (e.target.closest('[data-log]')) return logActivity(profile, s.date, () => sessionDetail(date, profile, back));
    if (e.target.closest('[data-route]')) return routesScreen(profile, s, () => sessionDetail(date, profile, back));
    const ex = e.target.closest('[data-exp]');
    if (ex) return exportSession(ex.dataset.exp, s, w, blocks, profile).catch(() => alert('No se pudo exportar la sesión.'));
    const mv = e.target.closest('[data-move]');
    if (mv && mv.dataset.move !== s.date) {
      const warn = await moveSession(s.date, mv.dataset.move);
      if (warn) alert(warn);
      sessionDetail(mv.dataset.move, profile, back);
    }
  });
}

// Calendario mensual: cuadrícula de lunes a domingo con la sesión de cada día.
export async function monthView(profile, ym) {
  const plan = await ensurePlan(profile);
  ym ??= (todayISO() < plan.start ? plan.start : todayISO()).slice(0, 7);
  const byDate = Object.fromEntries(allSessions(plan).map(x => [x.date, x]));
  const first = ym + '-01';
  const startIdx = (new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const gridStart = addDaysISO(first, -startIdx);
  const t = todayISO();
  const shift = n => { const d = new Date(first + 'T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
  const cells = Array.from({ length: 42 }, (_, i) => addDaysISO(gridStart, i));
  const rows = cells.slice(35).every(d => d.slice(0, 7) !== ym) ? cells.slice(0, 35) : cells;
  show(`<section>
      <p class="kicker">Plan</p>
      <h1>${plan.goal === 'event' ? 'Hacia tu evento' : 'Tu plan'}</h1>
      <div class="seg"><button data-weekview>Semana</button><button class="on">Mes</button></div>
      <div class="weeknav">
        <button class="btn ghost" data-ym="${shift(-1)}">‹</button>
        <div><b>${fmtDate(first, { month: 'long', year: 'numeric' })}</b></div>
        <button class="btn ghost" data-ym="${shift(1)}">›</button>
      </div>
      <div class="month">${['L', 'M', 'X', 'J', 'V', 'S', 'D'].map(d => `<span class="mh">${d}</span>`).join('')}
        ${rows.map(d => { const x = byDate[d];
          return `<button class="mc${d.slice(0, 7) !== ym ? ' out' : ''}${d === t ? ' today' : ''}" ${x ? `data-session="${d}"` : 'disabled'}>
            <span>${+d.slice(8)}</span>${x ? `<i style="background:${KINDS[W(x.id).kind].color}"></i><small>${hm(x.min)}</small>` : ''}</button>`; }).join('')}
      </div>
      <div class="legend">${Object.values(KINDS).map(k => `<span><i class="dot" style="background:${k.color}"></i>${k.name}</span>`).join('')}</div>
    </section>`, e => {
    if (e.target.closest('[data-weekview]')) return planView(profile);
    const m = e.target.closest('[data-ym]');
    if (m) return monthView(profile, m.dataset.ym);
    openSession(e, profile, () => monthView(profile, ym));
  }, 'plan');
}

// ---------- Ajustar: chat y editor manual de la semana ----------
const DAY_NAMES_L = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const SUGGEST = ['Estoy cansado', 'Esta semana no puedo salir', 'Dentro de 2 semanas no puedo salir', 'Esta semana solo puedo el martes 2 horas', 'La semana que viene puedo 3 días de 1 hora', 'El viernes puedo 60 minutos también', 'Deshacer los cambios de esta semana'];
const escH = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

function targetWeek(plan, offset) {
  const cur = weekStartOf(new Date());
  const ws = addDaysISO(cur < plan.start ? plan.start : cur, offset * 7);
  return plan.weeks.find(w => w.start === ws);
}

function weekSummary(w) {
  if (!w.sessions.length) return 'Semana de descanso completo.';
  return w.sessions.map(s => `• ${fmtDate(s.date, { weekday: 'long' })}: ${W(s.id).name} (${hm(metrics(buildSession(s.id, s.min)).min)})`).join('<br>');
}

// Aplica un ajuste a una semana y regenera desde hoy. Devuelve la respuesta del entrenador.
async function applyWeek(profile, offset, avail, count = 1) {
  let plan = await ensurePlan(profile);
  const w = targetWeek(plan, offset);
  if (!w) return 'Esa semana está fuera de tu plan.';
  for (let k = 0; k < count; k++) {
    const x = targetWeek(plan, offset + k);
    if (!x) break;
    if (avail) plan.overrides[x.start] = avail; else delete plan.overrides[x.start];
  }
  plan = generatePlan(profile, new Date(), plan);
  await store.set('plan', plan);
  const nw = plan.weeks.find(x => x.start === w.start);
  const label = count > 1 ? `${count} semanas desde el ${fmtDate(w.start, { day: 'numeric', month: 'long' })} (te enseño la primera)` : `semana del ${fmtDate(w.start, { day: 'numeric', month: 'long' })}`;
  if (!avail) return `Hecho: la ${label} vuelve a tu disponibilidad habitual.<br>${weekSummary(nw)}`;
  const days = avail.map((m, i) => m ? `${DAY_NAMES_L[i].toLowerCase()} ${hm(m)}` : null).filter(Boolean);
  const lost = nw.sessions.reduce((t, s) => t + s.min, 0) < (w.target ?? 0) * 0.85;
  return `Entendido para la ${label}: ${days.length ? days.join(', ') : 'ningún día'}.<br>${weekSummary(nw)}${lost ? '<br><span class="muted">Las dos semanas siguientes recuperarán parte de la carga, sin pasarse.</span>' : ''}`;
}

export async function coach(profile) {
  const key = await getKey();
  const log = (await store.get('chat')) ?? [{ from: 'bot', html: key
    ? 'Soy tu entrenador. Pregúntame lo que quieras sobre tu plan o tu forma, o dime cómo es tu semana: <i>"me voy de viaje del 10 al 15"</i>, <i>"¿por qué hoy toca esto?"</i>, <i>"estoy cansado, ¿qué hago?"</i>.'
    : 'Dime cómo es tu semana y la rehago. Por ejemplo: <i>"esta semana solo puedo el martes 2 horas"</i>, <i>"la semana que viene 3 días de 1 hora"</i> o <i>"esta semana no puedo salir"</i>.' }];
  const sugg = key ? ['¿Por qué hoy toca esto?', '¿Cómo voy para el evento?', 'Estoy cansado, ¿qué hago?', 'Me voy de viaje del lunes al miércoles', 'Esta semana solo puedo 3 días']
    : SUGGEST;
  show(`<section class="chat">
      <p class="kicker">Ajustar</p>
      <h1>Tu entrenador</h1>
      ${key ? '' : `<div class="card hint"><h2>Activa el entrenador con IA</h2>
        <p>Crea una clave gratis en <b>aistudio.google.com/apikey</b> (con tu cuenta de Google) y pégala aquí. Se guarda solo en este iPhone.</p>
        <div class="composer"><input name="aikey" placeholder="Clave de Gemini" autocomplete="off"><button class="btn" type="button" data-aikey>Guardar</button></div></div>`}
      <div class="msgs">${log.map(m => `<div class="bubble ${m.from}">${m.html}</div>`).join('')}</div>
      <div class="chips sugg">${sugg.map(q => `<button class="chip" data-q="${q}">${q}</button>`).join('')}</div>
      <form class="composer"><input name="q" placeholder="${key ? 'Pregunta a tu entrenador…' : 'Escribe cómo es tu semana…'}" autocomplete="off"><button class="btn">Enviar</button></form>
      <button class="btn ghost wide" data-weekly>Resumen de la semana</button>
      <button class="btn ghost wide" data-manual>Ajustar una semana a mano</button>
      <button class="btn ghost wide" data-history>Cambios del plan y por qué</button>
      ${key ? '<button class="btn ghost wide" data-aioff>Quitar la clave de la IA</button>' : ''}
      ${log.length > 1 ? '<button class="btn ghost wide" data-clear>Borrar la conversación</button>' : ''}
    </section>`, async e => {
    const q = e.target.closest('[data-q]');
    if (q) return send(q.dataset.q);
    if (e.target.closest('[data-manual]')) return manualWeek(profile, 0);
    if (e.target.closest('[data-history]')) return changesScreen(profile);
    if (e.target.closest('[data-weekly]')) return weeklyScreen(profile);
    if (e.target.closest('[data-aikey]')) { const v = document.querySelector('[name=aikey]').value.trim(); if (v) { await setKey(v); await store.del('chat'); } return coach(profile); }
    if (e.target.closest('[data-aioff]') && confirm('¿Quitar la clave? El chat volverá a ser el sencillo, sin IA.')) { await setKey(''); await store.del('chat'); return coach(profile); }
    if (e.target.closest('[data-clear]') && confirm('¿Borrar la conversación? Los cambios del plan se quedan.')) { await store.del('chat'); return coach(profile); }
  }, 'coach');
  const msgs = document.querySelector('.msgs'); msgs.lastElementChild?.scrollIntoView({ block: 'end' });
  document.querySelector('form.composer').onsubmit = e => { e.preventDefault(); const v = e.target.q.value.trim(); if (v) send(v); };

  let busy = false;
  async function send(text) {
    if (busy) return; busy = true;
    document.querySelectorAll('form.composer input, form.composer button, .sugg .chip').forEach(el => { el.disabled = true; });
    log.push({ from: 'me', html: escH(text), text });
    if (key) {
      msgs.insertAdjacentHTML('beforeend', `<div class="bubble me">${escH(text)}</div><div class="bubble bot muted">Pensando…</div>`);
      const wait = msgs.lastElementChild, t0 = Date.now();
      wait.scrollIntoView({ block: 'end' });
      const tick = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); wait.textContent = `Pensando… ${s} s${s > 15 ? ' (la IA va lenta; si tarda más, te respondo yo)' : ''}`; }, 1000);
      try { return await askAndShow(); } finally { clearInterval(tick); }
    }
    return simple();

    async function askAndShow() {
      try {
        const hist = log.filter(m => m.text != null).map(m => ({ from: m.from, text: m.text }));
        const r = await ask(profile, hist);
        log.push({ from: 'bot', text: r.text, html: toHtml(r.text) + (r.changed ? `<br><span class="muted small">✓ Plan cambiado: ${escH(r.changed.text)} Puedes deshacerlo en "Cambios del plan".</span>` : '') });
        await store.set('chat', log.slice(-40));
        return coach(profile);
      } catch (err) {
        if (/clave/.test(err.message)) { log.push({ from: 'bot', html: escH(err.message) + ' Revísala con el botón "Quitar la clave de la IA" y vuelve a pegarla.' }); await store.set('chat', log.slice(-40)); return coach(profile); }
        log.at(-1).note = escH(err.message);   // sin IA: se intenta con el chat sencillo
      }
      return simple();
    }

    async function simple() {
    const feel = feelingChange(text, await ensurePlan(profile));
    const range = parseRange(text, todayISO());
    let reply;
    if (range) reply = await applyRange(profile, range);
    else if (feel) { await applyChange(profile, feel); reply = `${feel.text}<br><span class="muted">Puedes deshacerlo en "Cambios del plan".</span>`; }
    else {
      const r = parse(text, availOf(profile.answers), DAY_KEYS.indexOf(profile.answers.longDay));
      reply = !r ? 'No te he entendido del todo. Prueba con días y horas, por ejemplo <i>"martes y jueves 1 h y el sábado 3 h"</i>, o ajusta la semana a mano con el botón de abajo.'
        : await applyWeek(profile, r.week, r.reset ? null : r.avail);
    }
    const note = log.at(-1).note;
    // Si la IA ha fallado y el chat sencillo tampoco lo entiende, mejor decirlo claro que contestar "no te he entendido".
    const html = note && !range && !feel && reply.startsWith('No te he entendido')
      ? `${note} Vuelve a preguntármelo en un rato. Mientras, puedo cambiar tu semana si me dices días y horas (<i>"esta semana solo puedo el martes 2 horas"</i>).`
      : (note ? `<span class="muted small">${note} Te respondo con el chat sencillo:</span><br>` : '') + reply;
    log.push({ from: 'bot', html });
    await store.set('chat', log.slice(-40));
    coach(profile);
    }
  }
}

// Disponibilidad para un rango de fechas (vacaciones, viajes). Se puede deshacer en "Cambios del plan".
async function applyRange(profile, r) {
  const plan = await ensurePlan(profile), t = todayISO();
  const base = availOf(profile.answers), longI = DAY_KEYS.indexOf(profile.answers.longDay), big = Math.max(...base);
  const overrides = {};
  let n = 0;
  for (let d = r.from < t ? t : r.from, k = 0; d <= r.to && k < 90; d = addDaysISO(d, 1), k++) {
    const ws = weekStartOf(new Date(d + 'T12:00:00'));
    if (!plan.weeks.some(w => w.start === ws)) continue;
    const i = (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7;
    const av = overrides[ws] ??= [...(plan.overrides[ws] ?? base)];
    av[i] = r.mode === 'off' ? 0 : r.min ?? Math.max(base[i], i >= 5 || i === longI ? big : 120);
    n++;
  }
  if (!n) return 'Esas fechas quedan fuera de tu plan.';
  const span = `del ${fmtDate(r.from < t ? t : r.from, { day: 'numeric', month: 'long' })} al ${fmtDate(r.to, { day: 'numeric', month: 'long' })}`;
  const text = r.mode === 'off' ? `Sin entrenar ${span}.` : `Disponibilidad ampliada ${span}: ${r.min ? `${hm(r.min)} cada día` : 'todos los días (2 h entre semana y salida larga el fin de semana)'}.`;
  await applyChange(profile, { key: `range:${Date.now()}`, title: r.mode === 'off' ? 'Días sin entrenar' : 'Más disponibilidad', text, mods: [], overrides });
  return `Hecho. ${text} ${r.mode === 'off' ? 'Las semanas siguientes recuperan parte de la carga, sin pasarse.' : 'La carga sigue tu progresión, que es lo seguro; con más días disponibles se reparte mejor y caben salidas más largas.'}<br><span class="muted">Puedes deshacerlo en "Cambios del plan".</span>`;
}

// Resumen de la semana pasada (con IA si hay clave).
async function weeklyScreen(profile, force = false) {
  show(`<section><button class="back" data-back>‹ Ajustar</button><h1>Resumen de la semana</h1><p class="muted">Preparando el resumen…</p></section>`, e => { if (e.target.closest('[data-back]')) coach(profile); });
  const w = await weeklySummary(profile, force);
  if (w) { w.seen = true; await store.set('weekly', w); }
  show(`<section>
      <button class="back" data-back>‹ Ajustar</button>
      <p class="kicker">${w ? `Semana del ${fmtDate(w.week, { day: 'numeric', month: 'long' })}` : 'Resumen'}</p>
      <h1>Resumen de la semana</h1>
      <div class="card">${w ? toHtml(w.text) : '<p class="muted">Todavía no hay una semana terminada en tu plan.</p>'}</div>
      ${w && !w.ai && (await getKey()) ? '<p class="muted small">La IA no ha respondido: este es el resumen con tus números.</p>' : ''}
      ${w ? '<button class="btn ghost wide" data-redo>Volver a generarlo</button>' : ''}
    </section>`, e => {
    if (e.target.closest('[data-back]')) return coach(profile);
    if (e.target.closest('[data-redo]')) return weeklyScreen(profile, true);
  });
}

async function manualWeek(profile, offset) {
  const plan = await ensurePlan(profile);
  const w = targetWeek(plan, offset);
  if (!w) return coach(profile);
  const cur = plan.overrides[w.start] ?? availOf(profile.answers);
  let count = 1;
  show(`<section>
      <button class="back" data-back>‹ Ajustar</button>
      <h1>Semana del ${fmtDate(w.start, { day: 'numeric', month: 'long' })}</h1>
      <div class="seg">${[0, 1, 2, 3].map(o => { const x = targetWeek(plan, o); return x ? `<button ${o === offset ? 'class="on"' : `data-off="${o}"`}>${o ? fmtDate(x.start, { day: 'numeric', month: 'short' }) : 'Esta'}</button>` : ''; }).join('')}</div>
      <p class="sub" style="margin-top:12px">Minutos que puedes entrenar cada día de esta semana (vacío = no puedes).${plan.overrides[w.start] ? ' <b>Esta semana ya está ajustada.</b>' : ''}</p>
      <div class="daymins">${DAY_NAMES_L.map((d, i) => `<label><span>${d.slice(0, 3)}</span><input inputmode="numeric" type="number" min="0" step="5" data-d="${i}" value="${cur[i] || ''}" placeholder="—"><em>min</em></label>`).join('')}</div>
      <div class="field" style="margin-top:16px"><label class="lbl">Aplicar a</label><div class="chips">${[1, 2, 3, 4].filter(n => targetWeek(plan, offset + n - 1)).map(n =>
        `<button class="chip${n === 1 ? ' on' : ''}" data-count="${n}">${n === 1 ? 'Solo esta semana' : `${n} semanas seguidas`}</button>`).join('')}</div>
        <p class="muted small">Útil para vacaciones: la misma disponibilidad en varias semanas.</p></div>
      <button class="btn wide" data-save>Rehacer la semana</button>
      <button class="btn ghost wide" data-reset>Volver a mi disponibilidad habitual</button>
    </section>`, async e => {
    if (e.target.closest('[data-back]')) return coach(profile);
    const off = e.target.closest('[data-off]');
    if (off) return manualWeek(profile, +off.dataset.off);
    const cn = e.target.closest('[data-count]');
    if (cn) { count = +cn.dataset.count; cn.parentElement.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === cn)); return; }
    const save = e.target.closest('[data-save]'), reset = e.target.closest('[data-reset]');
    if (!save && !reset) return;
    const avail = [...document.querySelectorAll('.daymins input')].map(i => +i.value || 0);
    const reply = await applyWeek(profile, offset, reset ? null : avail, count);
    const log = (await store.get('chat')) ?? [];
    log.push({ from: 'me', html: reset ? 'Vuelve a mi disponibilidad habitual' : `Ajuste manual (${count === 1 ? '1 semana' : `${count} semanas`})` }, { from: 'bot', html: reply });
    await store.set('chat', log.slice(-40));
    coach(profile);
  });
}

// Historial de cambios automáticos con su explicación y opción de deshacer.
async function changesScreen(profile) {
  const plan = await ensurePlan(profile);
  show(`<section>
      <button class="back" data-back>‹ Ajustar</button>
      <h1>Cambios del plan</h1>
      <p class="sub">MyBike revisa tus entrenos, tus sensaciones y tu frescura cada vez que abres la app. Lo que te protege se aplica solo; lo que sube la carga te lo propone.</p>
      ${historyList(plan)}
    </section>`, async e => {
    if (e.target.closest('[data-back]')) return coach(profile);
    const un = e.target.closest('[data-undo]');
    if (un) { const p = await undoChange(profile, un.dataset.undo); return changesScreen(p); }
  });
}
