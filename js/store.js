// Almacenamiento local en el móvil (IndexedDB), clave → valor.
const DB = 'mybike', STORE = 'kv';
let dbp;

function db() {
  dbp ??= new Promise((ok, ko) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
  return dbp;
}

async function tx(mode, fn) {
  const d = await db();
  return new Promise((ok, ko) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => ok(req?.result);
    t.onerror = () => ko(t.error);
  });
}

export const get = key => tx('readonly', s => s.get(key));
export const set = (key, val) => tx('readwrite', s => s.put(val, key));
export const del = key => tx('readwrite', s => s.delete(key));

// Pide al sistema que no borre los datos aunque falte espacio.
export async function persist() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
