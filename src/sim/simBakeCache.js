// ============================================================================
// Kept simulations, on this device (IndexedDB): the compressed bake of a
// simulated planet and its timeline, under the simulation's key. A project
// only stores the settings and that key: megabytes of maps stay out of the
// project document (and of its cloud copy). A bake that is missing here is
// simulated again from the settings.
// ============================================================================

const DB_NAME = 'procedural-planets-simulations';
const STORE = 'bakes';
/** Bakes kept on the device; the least recently used go first. */
const KEEP = 16;

let opening = null;
function open() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB is unavailable'));
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opening = null; reject(request.error); };
  });
  return opening;
}

function run(mode, action) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

/** { key, encoded: Uint8Array, timeline: Uint8Array[] } or null. */
export async function loadSimBake(key) {
  if (!key) return null;
  try {
    const record = await run('readonly', (store) => store.get(key));
    if (!record?.encoded) return null;
    // (touch: recently opened planets are the last to be evicted)
    run('readwrite', (store) => store.put({ ...record, used: Date.now() })).catch(() => {});
    return record;
  } catch {
    return null;
  }
}

export async function saveSimBake(key, encoded, timeline = []) {
  await run('readwrite', (store) => store.put({ key, encoded, timeline, used: Date.now() }));
  try {
    const all = await run('readonly', (store) => store.getAll());
    const extra = all.sort((a, b) => b.used - a.used).slice(KEEP);
    if (extra.length) await run('readwrite', (store) => { extra.forEach((record) => store.delete(record.key)); });
  } catch { /* eviction is best effort */ }
}
