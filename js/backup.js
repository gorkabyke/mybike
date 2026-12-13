// Copia de seguridad: exporta e importa todos los datos como un archivo .json.
import * as store from './store.js';

const KEYS = ['profile', 'plan', 'activities', 'chat'];   // las claves de Strava no se exportan   // se ampliará con plan, actividades y rutas en fases siguientes
const VERSION = 1;

export async function exportBackup() {
  const data = {};
  for (const k of KEYS) data[k] = await store.get(k);
  const file = new File(
    [JSON.stringify({ app: 'mybike', version: VERSION, exportedAt: new Date().toISOString(), data }, null, 1)],
    `mybike-copia-${new Date().toISOString().slice(0, 10)}.json`, { type: 'application/json' });

  // En iPhone, la hoja de compartir permite guardarlo en Archivos o iCloud Drive.
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Copia de MyBike' }); }
    catch (e) { if (e.name === 'AbortError') return false; throw e; }
  } else {
    const url = URL.createObjectURL(file);
    Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  await store.set('lastBackup', new Date().toISOString());
  return true;
}

export async function importBackup(file) {
  let json;
  try { json = JSON.parse(await file.text()); } catch { throw new Error('El archivo no es una copia válida.'); }
  if (json?.app !== 'mybike' || !json.data?.profile) throw new Error('El archivo no es una copia de MyBike.');
  if (json.version > VERSION) throw new Error('La copia es de una versión más nueva de la app.');
  for (const [k, v] of Object.entries(json.data)) if (KEYS.includes(k) && v != null) await store.set(k, v);
  await store.del('onboardingDraft');
  return json.exportedAt;
}

export async function backupAgeDays() {
  const last = await store.get('lastBackup');
  return last ? Math.floor((Date.now() - Date.parse(last)) / 864e5) : null;
}
