// Onboarding: 9 pasos definidos como datos y un único renderizador.
import * as store from './store.js';
import { availOf } from './profile.js';

const DAYS = [['L', 'Lun'], ['M', 'Mar'], ['X', 'Mié'], ['J', 'Jue'], ['V', 'Vie'], ['S', 'Sáb'], ['D', 'Dom']];

export const STEPS = [
  { title: 'Sobre ti', sub: 'Lo básico para calcular tus zonas.', fields: [
    { k: 'age', label: 'Edad', type: 'number', unit: 'años', min: 12, max: 90 },
    { k: 'sex', label: 'Sexo', type: 'select', opts: [['m', 'Hombre'], ['f', 'Mujer'], ['x', 'Prefiero no decirlo']] },
    { k: 'weight', label: 'Peso', type: 'number', unit: 'kg', min: 30, max: 200, step: 0.1 },
    { k: 'height', label: 'Altura', type: 'number', unit: 'cm', min: 120, max: 220, optional: true }
  ]},
  { title: 'Experiencia', sub: 'Cómo entrenas ahora mismo.', fields: [
    { k: 'years', label: 'Años montando en bici', type: 'select', opts: [['<1', 'Menos de 1'], ['1-3', '1–3'], ['3-5', '3–5'], ['5+', 'Más de 5']] },
    { k: 'hours', label: 'Horas por semana ahora', type: 'number', unit: 'h', min: 0, max: 40, step: 0.5 },
    { k: 'longKm', label: 'Tu salida más larga reciente', type: 'number', unit: 'km', min: 0, max: 400 },
    { k: 'longElev', label: 'Desnivel de esa salida', type: 'number', unit: 'm', min: 0, max: 8000, optional: true }
  ]},
  { title: 'Equipo', sub: 'Decide con qué precisión trabajará la app.', fields: [
    { k: 'bikes', label: 'Tipo de bici', type: 'multi', opts: [['road', 'Carretera'], ['gravel', 'Gravel'], ['mtb', 'MTB']] },
    { k: 'powerMeter', label: '¿Tienes potenciómetro?', type: 'toggle' },
    { k: 'hrMonitor', label: '¿Tienes pulsómetro?', type: 'toggle' },
    { k: 'device', label: 'Ciclocomputador', type: 'select', opts: [['garmin', 'Garmin'], ['wahoo', 'Wahoo'], ['other', 'Otro'], ['phone', 'Solo el móvil']] },
    { k: 'trainer', label: '¿Tienes rodillo?', type: 'toggle' }
  ]},
  { title: 'Tus métricas', sub: 'Si no sabes alguna, déjala vacía: la estimaremos y te propondremos un test.', fields: [
    { k: 'ftp', label: 'FTP (potencia umbral)', type: 'number', unit: 'W', min: 50, max: 600, optional: true, show: a => a.powerMeter },
    { k: 'hrMax', label: 'Frecuencia cardíaca máxima', type: 'number', unit: 'ppm', min: 120, max: 230, optional: true },
    { k: 'hrRest', label: 'Frecuencia cardíaca en reposo', type: 'number', unit: 'ppm', min: 30, max: 100, optional: true }
  ]},
  { title: 'Objetivo', sub: 'Hacia dónde apunta tu plan.', fields: [
    { k: 'goal', label: '¿Qué quieres conseguir?', type: 'select', opts: [
      ['event', 'Un evento con fecha'], ['ftp', 'Mejorar mi FTP'], ['endurance', 'Ganar fondo'],
      ['weight', 'Perder peso'], ['comeback', 'Volver tras un parón']] },
    { k: 'eventName', label: 'Nombre del evento', type: 'text', show: a => a.goal === 'event' },
    { k: 'eventDate', label: 'Fecha', type: 'date', show: a => a.goal === 'event' },
    { k: 'eventKm', label: 'Distancia', type: 'number', unit: 'km', min: 1, max: 1000, show: a => a.goal === 'event' },
    { k: 'eventElev', label: 'Desnivel', type: 'number', unit: 'm', min: 0, max: 10000, optional: true, show: a => a.goal === 'event' }
  ]},
  { title: 'Disponibilidad', sub: 'Es tu máximo de cada día: el plan elige qué días usar según la carga que toque.', fields: [
    { k: 'avail', label: 'Minutos que puedes entrenar cada día (vacío = ese día no)', type: 'daymins' },
    { k: 'longDay', label: 'Día de la salida larga', type: 'select', opts: DAYS },
    { k: 'trainerDays', label: 'Días de rodillo', type: 'multi', opts: DAYS, optional: true, show: a => a.trainer }
  ]},
  { title: 'Rutas', sub: 'Cómo quieres que sean tus rutas.', fields: [
    { k: 'baseZone', label: 'Zona habitual de salida', type: 'text', placeholder: 'Ej.: Barcelona' },
    { k: 'loopsOnly', label: 'Solo rutas circulares', type: 'toggle', def: true },
    { k: 'avoidTraffic', label: 'Evitar carreteras con tráfico', type: 'toggle', def: true },
    { k: 'surface', label: 'Superficie', type: 'select', opts: [['asphalt', 'Solo asfalto'], ['mixed', 'Asfalto y pistas']] }
  ]},
  { title: 'Integraciones', sub: 'Strava se conecta en la fase 3; aquí solo lo dejas indicado.', fields: [
    { k: 'strava', label: 'Quiero importar mis salidas desde Strava', type: 'toggle', def: true }
  ]},
  { title: 'Tu plan', sub: 'Cómo quieres que se comporte tu entrenador.', fields: [
    { k: 'planStyle', label: 'Estilo de plan', type: 'select', opts: [['rigid', 'Rígido: lo sigo tal cual'], ['flexible', 'Flexible: se adapta a mi semana']] },
    { k: 'explain', label: 'Explícame cada cambio del plan', type: 'toggle', def: true },
    { k: 'feedback', label: 'Feedback tras cada entreno', type: 'select', opts: [['quick', 'Rápido (solo RPE)'], ['detailed', 'Detallado (RPE, sueño, notas)']] }
  ]}
];

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const visible = (f, a) => !f.show || f.show(a);

function fieldHTML(f, a) {
  const v = a[f.k];
  const opt = f.optional ? ' <span class="opt">opcional</span>' : '';
  const head = `<label class="lbl">${esc(f.label)}${opt}</label>`;
  switch (f.type) {
    case 'number': return `<div class="field">${head}<div class="inp-unit">
      <input inputmode="decimal" type="number" data-k="${f.k}" value="${esc(v)}" min="${f.min ?? ''}" max="${f.max ?? ''}" step="${f.step ?? 1}">
      <span>${f.unit ?? ''}</span></div></div>`;
    case 'text': return `<div class="field">${head}<input type="text" data-k="${f.k}" value="${esc(v)}" placeholder="${esc(f.placeholder)}"></div>`;
    case 'date': return `<div class="field">${head}<input type="date" data-k="${f.k}" value="${esc(v)}"></div>`;
    case 'select': return `<div class="field">${head}<div class="chips">${f.opts.map(([val, txt]) =>
      `<button type="button" class="chip${v === val ? ' on' : ''}" data-k="${f.k}" data-v="${val}">${esc(txt)}</button>`).join('')}</div></div>`;
    case 'multi': return `<div class="field">${head}<div class="chips">${f.opts.map(([val, txt]) =>
      `<button type="button" class="chip${(v ?? []).includes(val) ? ' on' : ''}" data-k="${f.k}" data-v="${val}" data-multi>${esc(txt)}</button>`).join('')}</div></div>`;
    case 'daymins': return `<div class="field">${head}<div class="daymins">${DAYS.map(([d, t], i) =>
      `<label><span>${t}</span><input inputmode="numeric" type="number" min="0" max="600" step="5" data-k="avail" data-d="${i}" value="${esc((v ?? [])[i] || '')}" placeholder="—"><em>min</em></label>`).join('')}</div></div>`;
    case 'toggle': return `<div class="field row">${head}<button type="button" class="switch${v ? ' on' : ''}" data-k="${f.k}" data-toggle aria-pressed="${!!v}"></button></div>`;
  }
}

function missing(step, a) {
  for (const f of step.fields) {
    if (!visible(f, a) || f.optional || f.type === 'toggle') continue;
    const v = a[f.k];
    if (f.type === 'daymins') { if (!(v ?? []).some(m => +m >= 30)) return 'al menos un día con 30 min o más'; continue; }
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return f.label;
    if (f.type === 'number' && ((f.min != null && +v < f.min) || (f.max != null && +v > f.max)))
      return `${f.label} (entre ${f.min} y ${f.max} ${f.unit ?? ''})`;
  }
  return null;
}

// Pinta el onboarding en `root`. Llama a onDone(respuestas) al terminar.
// Con opts.only = índice de paso, edita solo ese paso (sin borrador); onCancel vuelve atrás.
export async function runOnboarding(root, onDone, opts = {}) {
  const single = opts.only != null;
  const draft = single ? { i: opts.only, a: structuredClone(opts.answers) }
    : (await store.get('onboardingDraft')) ?? { i: 0, a: {} };
  let { i, a } = draft;
  // Valores por defecto de los interruptores.
  for (const s of STEPS) for (const f of s.fields) if (f.type === 'toggle' && a[f.k] == null) a[f.k] = f.def ?? false;
  if (!Array.isArray(a.avail)) a.avail = a.days ? availOf(a) : Array(7).fill(0);

  const save = () => single ? null : store.set('onboardingDraft', { i, a });

  function render(err = '') {
    const s = STEPS[i];
    const last = single || i === STEPS.length - 1;
    root.innerHTML = `
      <section class="onb">
        ${single ? '<p class="kicker">Editar perfil</p>' : `<div class="progress"><div style="width:${((i + 1) / STEPS.length) * 100}%"></div></div>
        <p class="kicker">Paso ${i + 1} de ${STEPS.length}</p>`}
        <h1>${s.title}</h1>
        <p class="sub">${s.sub}</p>
        <form class="fields" novalidate>${s.fields.filter(f => visible(f, a)).map(f => fieldHTML(f, a)).join('')}</form>
        <p class="err">${esc(err)}</p>
        <nav class="nav">
          ${single ? '<button type="button" class="btn ghost" data-cancel>Cancelar</button>'
            : i > 0 ? '<button type="button" class="btn ghost" data-back>Atrás</button>' : '<span></span>'}
          <button type="button" class="btn" data-next>${single ? 'Guardar' : last ? 'Crear mi perfil' : 'Siguiente'}</button>
        </nav>
      </section>`;
  }

  root.onclick = async e => {
    const t = e.target.closest('button');
    if (!t) return;
    const k = t.dataset.k;
    if (t.hasAttribute('data-toggle')) { a[k] = !a[k]; render(); }
    else if (t.hasAttribute('data-multi')) {
      const set = new Set(a[k] ?? []);
      set.has(t.dataset.v) ? set.delete(t.dataset.v) : set.add(t.dataset.v);
      a[k] = [...set]; render();
    }
    else if (k) { a[k] = t.dataset.v; render(); }
    else if (t.hasAttribute('data-cancel')) return opts.onCancel?.();
    else if (t.hasAttribute('data-back')) { i--; render(); window.scrollTo(0, 0); }
    else if (t.hasAttribute('data-next')) {
      const m = missing(STEPS[i], a);
      if (m) return render(`Falta o no es válido: ${m}`);
      if (single) return onDone(a);
      if (i < STEPS.length - 1) { i++; render(); window.scrollTo(0, 0); }
      else { await store.del('onboardingDraft'); return onDone(a); }
    }
    save();
  };

  root.oninput = e => {
    const k = e.target.dataset.k;
    if (k === 'avail') { a.avail[+e.target.dataset.d] = +e.target.value || 0; save(); }
    else if (k) { a[k] = e.target.value; save(); }
  };

  render();
}
