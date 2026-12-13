import * as store from './store.js';
import { runOnboarding, STEPS } from './onboarding.js';
import { buildProfile, LEVEL_NAMES } from './profile.js';

const root = document.getElementById('app');

const GOALS = Object.fromEntries(STEPS[4].fields[0].opts);
const DAY_NAMES = { L: 'Lun', M: 'Mar', X: 'Mié', J: 'Jue', V: 'Vie', S: 'Sáb', D: 'Dom' };

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);

function zonesTable(zones, unit) {
  return `<table class="zones"><tbody>${zones.map(z => `
    <tr><td class="zid">${z.id}</td><td>${z.name}</td>
    <td class="num">${z.max ? `${z.min}–${z.max}` : `> ${z.min}`} ${unit}</td></tr>`).join('')}</tbody></table>`;
}

function home(p) {
  const a = p.answers;
  const est = '<span class="badge">estimado</span>';
  const goal = a.goal === 'event'
    ? `${a.eventName} · ${new Date(a.eventDate).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' })} · ${a.eventKm} km`
    : GOALS[a.goal];
  const installHint = isIOS() && !isStandalone()
    ? `<div class="card hint">Para instalar MyBike: pulsa <b>Compartir</b> en Safari → <b>Añadir a pantalla de inicio</b>.</div>` : '';

  root.innerHTML = `
    <section class="home">
      <p class="kicker">MyBike</p>
      <h1>Tu perfil está listo</h1>
      ${installHint}
      <div class="grid">
        <div class="card stat"><span>FTP</span><b>${p.ftp ?? '—'} W</b>${p.ftpEstimated ? est : ''}</div>
        <div class="card stat"><span>W/kg</span><b>${p.wkg ?? '—'}</b></div>
        <div class="card stat"><span>FC máx.</span><b>${p.hrMax ?? '—'} ppm</b>${p.hrMaxEstimated ? est : ''}</div>
        <div class="card stat"><span>Precisión</span><b class="small">${LEVEL_NAMES[p.level]}</b></div>
      </div>
      <div class="card"><h2>Objetivo</h2><p>${goal}</p></div>
      <div class="card"><h2>Tu semana</h2>
        <p>${(a.days ?? []).map(d => DAY_NAMES[d]).join(' · ')}</p>
        <p class="muted">Salida larga: ${DAY_NAMES[a.longDay]} · ${a.weekdayMin} min entre semana · ${a.weekendMin} min fin de semana</p>
      </div>
      ${p.level === 3 ? `<div class="card"><h2>Zonas de potencia</h2>${zonesTable(p.powerZones, 'W')}</div>` : ''}
      ${p.level >= 2 && p.hrZones.length ? `<div class="card"><h2>Zonas de frecuencia cardíaca</h2>${zonesTable(p.hrZones, 'ppm')}</div>` : ''}
      ${p.ftpEstimated || p.hrMaxEstimated ? '<p class="muted center">Los valores estimados se afinarán con un test y con tus entrenos.</p>' : ''}
      <button class="btn ghost wide" data-redo>Rehacer el cuestionario</button>
      <p class="muted center small">Plan de entrenamiento: próximamente (fase 2)</p>
    </section>`;

  root.onclick = async e => {
    if (!e.target.closest('[data-redo]')) return;
    if (!confirm('¿Rehacer el cuestionario? Tu perfil actual se sustituirá al terminarlo.')) return;
    await store.set('onboardingDraft', { i: 0, a: { ...p.answers } });
    start();
  };
  root.oninput = null;
}

async function start() {
  const draft = await store.get('onboardingDraft');
  const profile = await store.get('profile');
  if (profile && !draft) return home(profile);
  runOnboarding(root, async answers => {
    const p = buildProfile(answers);
    await store.set('profile', p);
    window.scrollTo(0, 0);
    home(p);
  });
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
store.persist();
start();
