import * as store from './store.js';
import { runOnboarding, STEPS } from './onboarding.js';
import { buildProfile, LEVEL_NAMES } from './profile.js';
import { exportBackup, importBackup, backupAgeDays } from './backup.js';
import { root, show, nav, fmtDate } from './ui.js';
import { today, planView, ensurePlan, coach } from './planui.js';
import { availOf } from './profile.js';
import { progress } from './progress.js';
import * as strava from './strava.js';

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
      <button class="btn ghost wide" data-go="strava">Strava</button>
    </section>`, e => {
    const go = e.target.closest('[data-go]')?.dataset.go;
    if (go === 'edit') editMenu();
    if (go === 'backup') backupScreen();
    if (go === 'strava') stravaScreen();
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

async function stravaScreen(note = '') {
  const c = await strava.getConf();
  const connected = !!c.refresh;
  const esc = s => String(s ?? '').replace(/"/g, '&quot;');
  show(`<section>
      <button class="back" data-home>‹ Perfil</button>
      <p class="kicker">Integraciones</p>
      <h1>Strava</h1>
      ${note ? `<div class="card hint">${note}</div>` : ''}
      ${connected ? `
        <div class="card"><h2>Conectado</h2><p>${c.athlete ? `Cuenta de ${c.athlete}` : 'Cuenta conectada'}</p>
          <p class="muted small">Última sincronización: ${c.lastSync ? fmtDate(c.lastSync, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'nunca'}</p></div>
        <button class="btn wide" data-sync>Sincronizar ahora</button>
        <p class="muted center small">También se sincroniza sola al abrir la app (como mucho una vez por hora).</p>
        <button class="btn ghost wide" data-off>Desconectar Strava</button>`
      : `
        <p class="sub">Pega los datos de tu aplicación de Strava (strava.com/settings/api). Se guardan solo en este iPhone.</p>
        <div class="fields">
          <div class="field"><label class="lbl">Client ID</label><input name="cid" inputmode="numeric" value="${esc(c.clientId)}"></div>
          <div class="field"><label class="lbl">Client Secret</label><input name="sec" type="password" autocomplete="off" value="${esc(c.clientSecret)}"></div>
        </div>
        <button class="btn wide" data-connect>Guardar y conectar</button>
        <h2 class="sec">¿Te ha dado un código?</h2>
        <p class="muted small">Si al autorizar Strava se abrió en Safari y te mostró un código, pégalo aquí.</p>
        <div class="composer"><input name="code" placeholder="Código de autorización" autocomplete="off"><button class="btn" data-code>Usar</button></div>`}
      <p class="msg"></p>
    </section>`, async e => {
    const t = e.target.closest('button'); if (!t) return;
    const msg = m => { root.querySelector('.msg').textContent = m; };
    if (t.hasAttribute('data-home')) return home();
    const q = n => root.querySelector(`[name=${n}]`)?.value.trim();
    try {
      if (t.hasAttribute('data-connect')) {
        if (!q('cid') || !q('sec')) return msg('Pega el Client ID y el Client Secret.');
        await store.set('strava', { ...c, clientId: q('cid'), clientSecret: q('sec') });
        location.href = await strava.authorizeURL();
      }
      if (t.hasAttribute('data-code')) {
        if (q('cid') && q('sec')) await store.set('strava', { ...c, clientId: q('cid'), clientSecret: q('sec') });
        await strava.exchangeCode(q('code'));
        return stravaScreen('Strava conectado. Sincronizando tus últimas salidas…').then(runSync);
      }
      if (t.hasAttribute('data-sync')) return runSync();
      if (t.hasAttribute('data-off') && confirm('¿Desconectar Strava? Las actividades ya importadas se quedan.')) { await strava.disconnect(); stravaScreen(); }
    } catch (err) { msg(err.message || 'No se pudo conectar con Strava.'); }
  });
}

async function runSync() {
  const m = root.querySelector('.msg');
  try {
    const n = await strava.sync(await store.get('profile'), (i, t) => { if (m) m.textContent = `Importando ${i} de ${t}…`; });
    stravaScreen(n ? `${n} salida${n > 1 ? 's' : ''} importada${n > 1 ? 's' : ''} de Strava.` : 'No hay salidas nuevas en Strava.');
  } catch (err) { if (m) m.textContent = err.message; }
}

// Vuelta de la autorización de Strava (?code=…&state=mybike).
async function stravaReturn() {
  const q = new URLSearchParams(location.search);
  if (q.get('state') !== 'mybike') return false;
  history.replaceState(null, '', location.pathname);
  if (q.get('error')) { stravaScreen('Has cancelado la autorización en Strava.'); return true; }
  const c = await strava.getConf();
  if (!c.clientSecret) {   // Se abrió en Safari, fuera de la app instalada: el código se pega a mano.
    show(`<section class="welcome"><h1>Casi está</h1><p class="sub">Strava se ha abierto fuera de la app. Copia este código, vuelve a MyBike → Perfil → Strava y pégalo en "¿Te ha dado un código?".</p>
      <div class="card"><b style="word-break:break-all">${q.get('code')}</b></div><button class="btn wide" data-copy>Copiar código</button></section>`,
      e => { if (e.target.closest('[data-copy]')) navigator.clipboard?.writeText(q.get('code')).then(() => alert('Código copiado.')); });
    return true;
  }
  try { await strava.exchangeCode(q.get('code')); stravaScreen('Strava conectado. Sincronizando tus últimas salidas…').then(runSync); }
  catch (err) { stravaScreen(err.message); }
  return true;
}

async function autoSync() {
  const c = await strava.getConf();
  if (!c.refresh || (c.lastSync && Date.now() - Date.parse(c.lastSync) < 36e5)) return;
  try { return await strava.sync(await store.get('profile')); } catch { return 0; }
}

async function start() {
  if (await stravaReturn()) return;
  const draft = await store.get('onboardingDraft');
  const profile = await store.get('profile');
  if (draft) return onboarding();
  if (profile) { autoSync().then(n => n && document.querySelector('.tabbar .on')?.click()); return go('today'); }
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
