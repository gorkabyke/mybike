// Pantallas del plan: Hoy, Plan (semanas) y detalle de sesión.
import * as store from './store.js';
import { show, fmtDate, todayISO, hm } from './ui.js';
import { WORKOUTS, KINDS, buildSession, metrics, target, zoneOf, ZONE_COLORS } from './workouts.js';
import { generatePlan, PHASES } from './plan.js';

const W = id => WORKOUTS[id];
const kindDot = id => `<i class="dot" style="background:${KINDS[W(id).kind].color}"></i>`;

export async function ensurePlan(profile, force = false) {
  let plan = await store.get('plan');
  if (!plan || force) { plan = generatePlan(profile); await store.set('plan', plan); }
  return plan;
}

const allSessions = plan => plan.weeks.flatMap(w => w.sessions.map(s => ({ ...s, week: w })));

function sessionCard(s, p, big = false) {
  const m = metrics(buildSession(s.id, s.min));
  return `<button class="card session${big ? ' big' : ''}" data-session="${s.date}">
    <span class="muted small">${fmtDate(s.date, { weekday: 'long', day: 'numeric', month: 'short' })}${s.indoor ? ' · rodillo' : ''}</span>
    <b>${kindDot(s.id)}${W(s.id).name}</b>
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

export async function today(profile) {
  const plan = await ensurePlan(profile);
  const t = todayISO();
  const ss = allSessions(plan);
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
      ${todays.length ? todays.map(s => sessionCard(s, profile, true)).join('') : '<div class="card"><b>Día de descanso</b><p class="muted">Descansar también es entrenar: aquí se asimila el trabajo.</p></div>'}
      ${next ? `<h2 class="sec">Próxima sesión</h2>${sessionCard(next, profile)}` : ''}
    </section>`, e => openSession(e, profile, () => today(profile)), 'today');
}

const addDaysISO = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

function openSession(e, profile, back) {
  const b = e.target.closest('[data-session]');
  if (b) sessionDetail(b.dataset.session, profile, back);
}

export async function planView(profile, weekIdx) {
  const plan = await ensurePlan(profile);
  const t = todayISO();
  if (weekIdx == null) weekIdx = Math.max(0, plan.weeks.findIndex(w => t < addDaysISO(w.start, 7)));
  const w = plan.weeks[weekIdx];
  const totals = w.sessions.reduce((acc, s) => { const m = metrics(buildSession(s.id, s.min)); acc.min += m.min; acc.tss += m.tss; return acc; }, { min: 0, tss: 0 });
  const bars = plan.weeks.map((x, i) => {
    const tss = x.sessions.reduce((s, y) => s + (y.id === 'event' ? 0 : metrics(buildSession(y.id, y.min)).tss), 0);
    return { i, tss, phase: x.phase };
  });
  const maxT = Math.max(...bars.map(b => b.tss));
  show(`<section>
      <p class="kicker">Plan</p>
      <h1>${plan.goal === 'event' ? 'Hacia tu evento' : 'Tu plan'}</h1>
      <div class="loadbars">${bars.map(b => `<button data-week="${b.i}" class="${b.i === weekIdx ? 'on' : ''} ph-${b.phase}" style="height:${Math.max(8, b.tss / maxT * 56)}px" aria-label="Semana ${b.i + 1}"></button>`).join('')}</div>
      <div class="weeknav">
        <button class="btn ghost" data-week="${weekIdx - 1}" ${weekIdx === 0 ? 'disabled' : ''}>‹</button>
        <div><b>Semana ${w.n} · ${PHASES[w.phase]}${w.recovery ? ' (descarga)' : ''}</b>
          <span class="muted small">${fmtDate(w.start, { day: 'numeric', month: 'short' })} · ${hm(totals.min)} · TSS ${totals.tss}</span></div>
        <button class="btn ghost" data-week="${weekIdx + 1}" ${weekIdx === plan.weeks.length - 1 ? 'disabled' : ''}>›</button>
      </div>
      ${w.sessions.map(s => sessionCard(s, profile)).join('')}
      <button class="btn ghost wide" data-regen>Regenerar el plan</button>
      <p class="muted center small">Se crea de nuevo a partir de tu perfil actual.</p>
    </section>`, async e => {
    const wk = e.target.closest('[data-week]');
    if (wk && !wk.disabled) return planView(profile, +wk.dataset.week);
    if (e.target.closest('[data-regen]')) {
      if (!confirm('¿Regenerar el plan desde tu perfil actual? Se sustituirá el plan de ahora.')) return;
      await ensurePlan(profile, true);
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
      <p class="muted">${fmtDate(s.date, { weekday: 'long', day: 'numeric', month: 'long' })}${s.indoor ? ' · rodillo' : ''}</p>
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
      ${w.climb ? '<p class="muted center small">En la fase de rutas, MyBike te buscará un puerto para esta sesión.</p>' : ''}
    </section>`, e => { if (e.target.closest('[data-back]')) back(); });
}
