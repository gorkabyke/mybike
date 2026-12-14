// Registro de entrenos, cumplimiento del plan y pestaña Progreso.
import * as store from './store.js';
import { show, fmtDate, todayISO, hm } from './ui.js';
import { parseFIT, parseGPX, analyse, rpeTSS, loadSeries, POWER_BESTS } from './analysis.js';
import { WORKOUTS, buildSession, metrics } from './workouts.js';
import { forecast, forecastChart } from './adapt.js';

export const getActivities = async () => (await store.get('activities')) ?? [];
export const saveActivities = list => store.set('activities', list.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)));

// Cumplimiento de una sesión planificada según lo registrado ese día.
export function statusOf(session, activities) {
  const done = activities.filter(a => a.date === session.date);
  if (!done.length) return session.date < todayISO() ? 'missed' : null;
  const plan = metrics(buildSession(session.id, session.min));
  const min = done.reduce((s, a) => s + a.min, 0), tss = done.reduce((s, a) => s + (a.tss ?? 0), 0);
  const ratio = Math.min(min / plan.min, tss && plan.tss ? tss / plan.tss : 1);
  return ratio >= 0.8 ? 'done' : 'partial';
}
export const STATUS = { done: ['✓', 'Completada', 'ok'], partial: ['½', 'Parcial', 'warn'], missed: ['✕', 'No realizada', 'bad'] };
export const statusBadge = st => st ? `<span class="st ${STATUS[st][2]}">${STATUS[st][0]} ${STATUS[st][1]}</span>` : '';

const tsbLabel = t => t > 15 ? 'Muy fresco' : t > 5 ? 'Fresco' : t > -10 ? 'Equilibrado' : t > -25 ? 'Cargado' : 'Muy cargado';

// Gráfico de forma (CTL), fatiga (ATL) y frescura (TSB).
function loadChart(series) {
  const W = 300, H = 120, vals = series.flatMap(d => [d.ctl, d.atl, d.tsb]);
  const hi = Math.max(20, ...vals), lo = Math.min(-20, ...vals);
  const x = i => i / (series.length - 1) * W, y = v => H - (v - lo) / (hi - lo) * H;
  const line = k => series.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(d[k]).toFixed(1)}`).join('');
  return `<svg class="chart load" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" class="ftpline"/>
    <path d="${line('tsb')}" class="l-tsb"/><path d="${line('atl')}" class="l-atl"/><path d="${line('ctl')}" class="l-ctl"/></svg>
    <div class="legend"><span><i class="dot" style="background:#5aa0ff"></i>Forma (CTL)</span><span><i class="dot" style="background:#ff5a5a"></i>Fatiga (ATL)</span><span><i class="dot" style="background:#f2c14e"></i>Frescura (TSB)</span></div>`;
}

export async function progress(profile) {
  const acts = await getActivities();
  const series = loadSeries(acts, 90), now = series.at(-1);
  const best = {}; const recentBest = {};
  const since = new Date(Date.now() - 42 * 864e5).toISOString().slice(0, 10);
  for (const a of acts) for (const [d, w] of Object.entries(a.bests ?? {})) {
    best[d] = Math.max(best[d] ?? 0, w); if (a.date >= since) recentBest[d] = Math.max(recentBest[d] ?? 0, w);
  }
  const plan = await store.get('plan');
  const fc = plan ? forecast(plan, acts) : null;
  const fcCard = fc ? `<div class="card"><h2>${fc.event ? 'Previsión para el evento' : 'Previsión al final del plan'}</h2>
      <p class="muted small">${fmtDate(fc.date, { weekday: 'long', day: 'numeric', month: 'long' })}, si sigues el plan</p>
      <div class="grid three">
        <div class="card stat"><span>Forma</span><b>${fc.ctl}</b><span class="small">hoy ${fc.ctlNow}</span></div>
        <div class="card stat"><span>Fatiga</span><b>${fc.atl}</b></div>
        <div class="card stat"><span>Frescura</span><b>${fc.tsb > 0 ? '+' : ''}${fc.tsb}</b></div>
      </div>
      <p><b>${fc.label}.</b> ${fc.advice}</p>
      ${forecastChart(fc)}
      <div class="legend"><span><i class="dot" style="background:#5aa0ff"></i>Forma prevista</span><span><i class="dot" style="background:#f2c14e"></i>Frescura prevista</span></div>
      ${fc.few ? '<p class="muted small">Con pocos entrenos registrados la previsión es orientativa: se afina con cada salida.</p>' : ''}</div>` : '';
  show(`<section>
      <p class="kicker">Progreso</p>
      <h1>Tu forma</h1>
      <div class="grid three">
        <div class="card stat"><span>Forma</span><b>${Math.round(now.ctl)}</b></div>
        <div class="card stat"><span>Fatiga</span><b>${Math.round(now.atl)}</b></div>
        <div class="card stat"><span>Frescura</span><b>${Math.round(now.tsb)}</b><span class="small">${tsbLabel(now.tsb)}</span></div>
      </div>
      ${fcCard}
      <div class="card"><h2>Últimos 90 días</h2>${acts.length ? loadChart(series) : '<p class="muted">Registra tu primer entreno para ver la evolución.</p>'}</div>
      ${Object.keys(best).length ? `<div class="card"><h2>Curva de potencia</h2><table class="zones"><tbody>
        <tr><td class="muted small"></td><td class="num muted small">Últimas 6 semanas</td><td class="num muted small">Mejor</td></tr>
        ${POWER_BESTS.filter(([d]) => best[d]).map(([d, l]) => `<tr><td>${l}</td><td class="num">${recentBest[d] ? recentBest[d] + ' W' : '—'}</td><td class="num"><b>${best[d]} W</b></td></tr>`).join('')}
      </tbody></table></div>` : ''}
      <button class="btn wide" data-log>Registrar entreno</button>
      <h2 class="sec">Actividades</h2>
      ${acts.length ? acts.slice(0, 30).map(a => `<button class="card session" data-act="${a.id}">
        <span class="muted small">${fmtDate(a.date, { weekday: 'long', day: 'numeric', month: 'short' })}</span>
        <b>${escH(a.name)}</b><span class="muted">${hm(a.min)}${a.distKm ? ` · ${a.distKm} km` : ''}${a.elev ? ` · ${a.elev} m+` : ''}${a.tss != null ? ` · TSS ${a.tss}` : ''}</span></button>`).join('')
        : '<p class="muted">Aún no hay actividades.</p>'}
    </section>`, async e => {
    if (e.target.closest('[data-log]')) return logActivity(profile, todayISO(), () => progress(profile));
    const a = e.target.closest('[data-act]');
    if (a) activityDetail(a.dataset.act, profile, () => progress(profile));
  }, 'progress');
}

// Registrar: subir archivo o registro manual. date = fecha sugerida (p. ej. la de la sesión).
export function logActivity(profile, date, back) {
  const detailed = profile.answers.feedback === 'detailed';
  let rpe = 5, sleep = null;
  show(`<section>
      <button class="back" data-back>‹ Volver</button>
      <h1>Registrar entreno</h1>
      <label class="btn wide file">Subir archivo .FIT o .GPX<input type="file" accept=".fit,.gpx,application/octet-stream,application/gpx+xml" hidden></label>
      <p class="muted center small">Desde Garmin Connect, Strava o tu ciclocomputador. La fase 3b los traerá solos desde Strava.</p>
      <p class="msg"></p>
      <h2 class="sec">O a mano</h2>
      <div class="fields">
        <div class="field"><label class="lbl">Fecha</label><input type="date" name="date" value="${date}"></div>
        <div class="field"><label class="lbl">Duración</label><div class="inp-unit"><input type="number" inputmode="numeric" name="min" min="5" max="900"><span>min</span></div></div>
        <div class="field"><label class="lbl">Distancia <span class="opt">opcional</span></label><div class="inp-unit"><input type="number" inputmode="decimal" name="km" step="0.1"><span>km</span></div></div>
        ${rpeField(rpe)}
        ${detailed ? sleepField(null) : ''}
        <div class="field"><label class="lbl">Notas <span class="opt">opcional</span></label><input type="text" name="notes" placeholder="Cómo te has sentido…"></div>
      </div>
      <button class="btn wide" data-save>Guardar entreno</button>
    </section>`, async e => {
    if (e.target.closest('[data-back]')) return back();
    const r = e.target.closest('[data-rpe]'); if (r) { rpe = +r.dataset.rpe; mark(r); }
    const sl = e.target.closest('[data-sleep]'); if (sl) { sleep = sl.dataset.sleep; mark(sl); }
    if (e.target.closest('[data-save]')) {
      const q = n => document.querySelector(`[name=${n}]`).value;
      const min = +q('min');
      if (!q('date') || !(min >= 5)) return msg('Pon la fecha y la duración.');
      const act = { id: Date.now().toString(36), date: q('date'), source: 'manual', name: 'Entreno registrado a mano', min,
        distKm: +q('km') || null, rpe, sleep, notes: q('notes'), tss: rpeTSS(min, rpe), loadBy: 'sensaciones' };
      await saveActivities([...(await getActivities()), act]);
      activityDetail(act.id, profile, back);
    }
  });
  document.querySelector('input[type=file]').onchange = async ev => {
    const file = ev.target.files[0]; if (!file) return;
    try {
      const isFit = /\.fit$/i.test(file.name);
      const { recs } = isFit ? parseFIT(await file.arrayBuffer()) : parseGPX(await file.text());
      const m = analyse(recs, profile);
      const local = new Date(m.start); local.setMinutes(local.getMinutes() - local.getTimezoneOffset());
      const act = { id: Date.now().toString(36), date: local.toISOString().slice(0, 10), source: isFit ? 'fit' : 'gpx',
        name: `Salida de ${hm(m.min)}`, rpe: null, ...m };
      if (act.tss == null) { act.tss = rpeTSS(act.min, 5); act.loadBy = 'sensaciones'; }
      await saveActivities([...(await getActivities()), act]);
      activityDetail(act.id, profile, back, true);
    } catch (err) { msg(err.message || 'No se pudo leer el archivo.'); }
  };
}
const escH = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const msg = t => { const m = document.querySelector('.msg'); if (m) m.textContent = t; };
const mark = el => { el.parentElement.querySelectorAll('.chip').forEach(c => c.classList.remove('on')); el.classList.add('on'); };
const rpeField = v => `<div class="field"><label class="lbl">Esfuerzo percibido (RPE)</label><div class="chips rpe">${Array.from({ length: 10 }, (_, i) =>
  `<button type="button" class="chip${v === i + 1 ? ' on' : ''}" data-rpe="${i + 1}">${i + 1}</button>`).join('')}</div><p class="muted small">1 = paseo · 5 = exigente pero cómodo · 10 = máximo</p></div>`;
const sleepField = v => `<div class="field"><label class="lbl">Cómo has dormido</label><div class="chips">${[['bad', 'Mal'], ['ok', 'Normal'], ['good', 'Bien']].map(([k, t]) =>
  `<button type="button" class="chip${v === k ? ' on' : ''}" data-sleep="${k}">${t}</button>`).join('')}</div></div>`;

export async function activityDetail(id, profile, back, askFeedback = false) {
  const acts = await getActivities();
  const a = acts.find(x => x.id === id);
  if (!a) return back();
  const plan = await store.get('plan');
  const ses = plan?.weeks.flatMap(w => w.sessions).find(s => s.date === a.date);
  const st = ses ? statusOf(ses, acts) : null;
  const zn = a.zones, zmax = zn ? Math.max(...zn, 1) : 1;
  const zUnit = a.loadBy === 'potencia' ? profile.powerZones : profile.hrZones;
  const stat = (l, v) => v != null ? `<div class="card stat"><span>${l}</span><b>${v}</b></div>` : '';
  show(`<section>
      <button class="back" data-back>‹ Volver</button>
      <p class="kicker">${fmtDate(a.date, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
      <h1>${escH(a.name)}</h1>
      ${ses ? `<div class="card"><h2>Sesión del plan</h2><p><b>${WORKOUTS[ses.id].name}</b> · ${hm(metrics(buildSession(ses.id, ses.min)).min)} ${statusBadge(st)}</p></div>` : ''}
      <div class="grid three">
        ${stat('Duración', hm(a.min))}${stat('Distancia', a.distKm != null ? a.distKm + ' km' : null)}${stat('Desnivel', a.elev != null ? a.elev + ' m' : null)}
        ${stat('TSS', a.tss)}${stat('IF', a.IF?.toFixed?.(2))}${stat('Pot. normalizada', a.np != null ? a.np + ' W' : null)}
        ${stat('Pot. media', a.avgW != null ? a.avgW + ' W' : null)}${stat('FC media', a.avgHr != null ? a.avgHr + ' ppm' : null)}${stat('FC máx.', a.maxHr != null ? a.maxHr + ' ppm' : null)}
      </div>
      <p class="muted small">Carga calculada por ${a.loadBy}.</p>
      ${zn ? `<div class="card"><h2>Tiempo en zonas (${a.loadBy})</h2>${zn.map((m, i) => `<div class="zbar"><span>Z${i + 1}</span><i style="width:${m / zmax * 100}%"></i><em>${hm(m)}</em></div>`).join('')}</div>` : ''}
      <div class="card ${askFeedback ? 'hint' : ''}"><h2>${askFeedback ? '¿Qué tal ha ido?' : 'Sensaciones'}</h2>${rpeField(a.rpe)}${profile.answers.feedback === 'detailed' ? sleepField(a.sleep) : ''}
        <input type="text" name="notes" value="${(a.notes ?? '').replace(/"/g, '&quot;')}" placeholder="Notas"></div>
      <button class="btn wide" data-save>Guardar</button>
      <button class="btn ghost wide" data-del>Eliminar actividad</button>
    </section>`, async e => {
    if (e.target.closest('[data-back]')) return back();
    const r = e.target.closest('[data-rpe]'); if (r) { a.rpe = +r.dataset.rpe; mark(r); }
    const sl = e.target.closest('[data-sleep]'); if (sl) { a.sleep = sl.dataset.sleep; mark(sl); }
    if (e.target.closest('[data-save]')) {
      a.notes = document.querySelector('[name=notes]').value;
      if (a.loadBy === 'sensaciones' && a.rpe) a.tss = rpeTSS(a.min, a.rpe);
      await saveActivities(acts); return back();
    }
    if (e.target.closest('[data-del]') && confirm('¿Eliminar esta actividad?')) {
      await saveActivities(acts.filter(x => x.id !== id)); back();
    }
  });
}
