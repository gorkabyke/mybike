import * as store from './store.js';
import { runOnboarding, STEPS } from './onboarding.js';
import { buildProfile, LEVEL_NAMES } from './profile.js';
import { exportBackup, importBackup, backupAgeDays } from './backup.js';
import { root, show, nav, fmtDate } from './ui.js';
import { today, planView, ensurePlan, coach } from './planui.js';
import { availOf } from './profile.js';
import { progress } from './progress.js';

const GOALS = Object.fromEntries(STEPS[4].fields[0].opts);
const DAY_NAMES = { L: 'Lun', M: 'Mar', X: 'Mié', J: 'Jue', V: 'Vie', S: 'Sáb', D: 'Dom' };

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);

function zonesTable(zones, unit) {
  return `<table class="zones"><tbody>${zones.map(z => `
    <tr><td class="zid">${z.id}</td><td>${z.name}</td>
    <td class="num">${z.max ? `${z.min}–${z.max}` : `> ${z.min}`} ${unit}</td></tr>`).join('')}</tbody></table>`;
}

function historyCard(p) {
  if ((p.history ?? []).length < 2) return '';
  return `<div class="card"><h2>Evolución</h2><table class="zones"><tbody>${[...p.history].reverse().slice(0, 6).map(h => `
    <tr><td>${fmtDate(h.date, { day: 'numeric', month: 'short' })}</td>
    <td class="num">${h.ftp ?? '—'} W</td><td class="num">${h.weight ?? '—'} kg</td></tr>`).join('')}</tbody></table></div>`;
}

async function home() {
  const p = await store.get('profile');
  const a = p.answers;
  const est = '<span class="badge">estimado</span>';
  const goal = a.goal === 'event' ? `${a.eventName} · ${fmtDate(a.eventDate)} · ${a.eventKm} km` : GOALS[a.goal];
  const age = await backupAgeDays();
  const installHint = isIOS() && !isStandalone()
    ? `<div class="card hint">Para instalar MyBike: pulsa <b>Compartir</b> en Safari → <b>Añadir a pantalla de inicio</b>.</div>` : '';
  const backupHint = age == null || age > 14
    ? `<div class="card hint" data-go="backup">${age == null ? 'Aún no tienes copia de seguridad.' : `Tu última copia es de hace ${age} días.`} <b>Hacer una copia →</b></div>` : '';

  show(`
    <section class="home">
      <p class="kicker">MyBike</p>
      <h1>Tu perfil</h1>
      ${installHint}${backupHint}
      <div class="grid">
        <div class="card stat"><span>FTP</span><b>${p.ftp ?? '—'} W</b>${p.ftpEstimated ? est : ''}</div>
        <div class="card stat"><span>W/kg</span><b>${p.wkg ?? '—'}</b></div>
        <div class="card stat"><span>FC máx.</span><b>${p.hrMax ?? '—'} ppm</b>${p.hrMaxEstimated ? est : ''}</div>
        <div class="card stat"><span>Precisión</span><b class="small">${LEVEL_NAMES[p.level]}</b></div>
      </div>
      <div class="card"><h2>Objetivo</h2><p>${goal}</p></div>
      <div class="card"><h2>Tu semana</h2>
        <p>${availOf(a).map((m, i) => m ? `${Object.values(DAY_NAMES)[i]} ${m}′` : null).filter(Boolean).join(' · ')}</p>
        <p class="muted">Salida larga preferida: ${DAY_NAMES[a.longDay]}</p>
      </div>
      ${p.level === 3 ? `<div class="card"><h2>Zonas de potencia</h2>${zonesTable(p.powerZones, 'W')}</div>` : ''}
      ${p.level >= 2 && p.hrZones.length ? `<div class="card"><h2>Zonas de frecuencia cardíaca</h2>${zonesTable(p.hrZones, 'ppm')}</div>` : ''}
      ${historyCard(p)}
      ${p.ftpEstimated || p.hrMaxEstimated ? '<p class="muted center">Los valores estimados se afinarán con un test y con tus entrenos.</p>' : ''}
      <div class="actions">
        <button class="btn ghost" data-go="edit">Editar perfil</button>
        <button class="btn ghost" data-go="backup">Copia de seguridad</button>
      </div>
    </section>`, e => {
    const go = e.target.closest('[data-go]')?.dataset.go;
    if (go === 'edit') editMenu();
    if (go === 'backup') backupScreen();
  }, 'profile');
}

async function editMenu() {
  const p = await store.get('profile');
  show(`
    <section>
      <button class="back" data-home>‹ Perfil</button>
      <h1>Editar perfil</h1>
      <p class="sub">Cambia solo lo que necesites; las zonas se recalculan solas.</p>
      <div class="list">${STEPS.map((s, i) => `<button class="row-btn" data-step="${i}"><span>${s.title}</span><span class="muted">›</span></button>`).join('')}</div>
      <button class="btn ghost wide" data-redo>Rehacer el cuestionario completo</button>
    </section>`, async e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.hasAttribute('data-home')) return home();
    if (t.hasAttribute('data-redo')) {
      if (!confirm('¿Rehacer el cuestionario? Tu perfil se actualizará al terminarlo.')) return;
      await store.set('onboardingDraft', { i: 0, a: { ...p.answers } });
      return start();
    }
    runOnboarding(root, async a => {
      const np = buildProfile(a, p);
      await store.set('profile', np);
      await ensurePlan(np, 'update');
      home();
    }, { only: +t.dataset.step, answers: p.answers, onCancel: editMenu });
  });
}

async function backupScreen() {
  const age = await backupAgeDays();
  const last = await store.get('lastBackup');
  show(`
    <section>
      <button class="back" data-home>‹ Perfil</button>
      <h1>Copia de seguridad</h1>
      <p class="sub">Tus datos solo viven en este iPhone. Guarda una copia en Archivos o iCloud Drive para no perderlos si cambias de móvil o se borran los datos de Safari.</p>
      <div class="card"><h2>Última copia</h2><p>${last ? `${fmtDate(last)} (hace ${age} días)` : 'Nunca'}</p></div>
      <button class="btn wide" data-export>Exportar copia</button>
      <label class="btn ghost wide file">Restaurar desde un archivo<input type="file" accept="application/json,.json" hidden></label>
      <p class="msg"></p>
    </section>`, async e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.hasAttribute('data-home')) return home();
    if (t.hasAttribute('data-export')) {
      try { if (await exportBackup()) backupScreen(); }
      catch { root.querySelector('.msg').textContent = 'No se pudo exportar la copia.'; }
    }
  });
  root.querySelector('input[type=file]').onchange = e => restore(e.target.files[0]);
}

async function restore(file) {
  if (!file) return;
  if (await store.get('profile') && !confirm('Restaurar sustituirá los datos actuales. ¿Continuar?')) return;
  try {
    const date = await importBackup(file);
    alert(`Copia restaurada${date ? ` (del ${fmtDate(date)})` : ''}.`);
    go('today');
  } catch (err) {
    const m = root.querySelector('.msg');
    if (m) m.textContent = err.message; else alert(err.message);
  }
}

function welcome() {
  show(`
    <section class="welcome">
      <img src="icons/icon-192.png" alt="" class="logo">
      <h1>MyBike</h1>
      <p class="sub">Tu entrenador de ciclismo: un plan que se adapta a ti y rutas pensadas para cada sesión.</p>
      <button class="btn wide" data-start>Empezar</button>
      <label class="btn ghost wide file">Restaurar una copia<input type="file" accept="application/json,.json" hidden></label>
      <p class="msg"></p>
    </section>`, e => { if (e.target.closest('[data-start]')) onboarding(); });
  root.querySelector('input[type=file]').onchange = e => restore(e.target.files[0]);
}

function onboarding() {
  runOnboarding(root, async answers => {
    const np = buildProfile(answers, await store.get('profile'));
    await store.set('profile', np);
    await ensurePlan(np, (await store.get('plan')) ? 'update' : 'fresh');
    go('today');
  });
}

async function start() {
  const draft = await store.get('onboardingDraft');
  const profile = await store.get('profile');
  if (draft) return onboarding();
  if (profile) return go('today');
  welcome();
}

async function go(tab) {
  const p = await store.get('profile');
  if (tab === 'today') return today(p);
  if (tab === 'plan') return planView(p);
  if (tab === 'coach') return coach(p);
  if (tab === 'progress') return progress(p);
  home();
}
nav.go = go;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
store.persist();
start();
