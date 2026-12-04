// ============================================================================
// Addons: optional features that are not part of the initial download.
//
// An addon is a plain object { name, ...its API } plus an optional async
// prepare() for one-time work (generated textures, models). The built-in
// ones are fetched with a dynamic import() the first time a planet needs
// them, so their code and their setup cost nothing until then; the browser
// caches the chunk like any other script.
//
//   loadAddon('trees')            fetch + prepare (once), resolves the addon
//   registerAddon(TreesAddon)     install an addon imported eagerly
//                                 (procedural-planets/addons/trees)
//   getAddon / addonStatus / onAddonChange   for UIs (loading indicators)
//   setAddonEnabled('trees', false)          switch an addon off: never
//                                 fetched, and planets drop what it drew
//                                 (their params are left as they are)
//
// Built-in addons:
//   trees   forest rendering (PlanetForest): loaded when a planet with
//           treesEnabled is approached; the terrain's forest-floor shading
//           is in the core and does not wait for it
// ============================================================================

const BUILTIN = {
  trees: () => import('./forest/treesAddon.js').then((m) => m.TreesAddon),
};

/** Names of the built-in addons. */
export const ADDONS = Object.freeze(Object.keys(BUILTIN));

const _ready = new Map();       // name -> addon
const _pending = new Map();     // name -> Promise<addon>
const _errors = new Map();      // name -> Error
const _listeners = new Set();
const _disabled = new Set();

/** Whether an addon is switched on (all are, unless setAddonEnabled(name, false)). */
export function isAddonEnabled(name) {
  return !_disabled.has(name);
}

/**
 * Switch an addon on or off. Off: it is not fetched, and planets stop
 * drawing what it adds (as if its feature were disabled in their params).
 * Switching on does not fetch it by itself: planets do when they need it.
 */
export function setAddonEnabled(name, enabled) {
  if (enabled === isAddonEnabled(name)) return;
  if (enabled) _disabled.delete(name); else _disabled.add(name);
  notify(name);
}

function notify(name) {
  for (const fn of _listeners) {
    try { fn(name, addonStatus(name)); } catch (e) { console.error(e); }
  }
}

/** 'idle' | 'loading' | 'ready' | 'error' (whether it is loaded, not whether it is enabled) */
export function addonStatus(name) {
  if (_ready.has(name)) return 'ready';
  if (_pending.has(name)) return 'loading';
  if (_errors.has(name)) return 'error';
  return 'idle';
}

/** The addon if it is loaded and prepared, else null. */
export function getAddon(name) {
  return _ready.get(name) ?? null;
}

/**
 * Install an addon object (e.g. imported from procedural-planets/addons/trees
 * to have it in the main bundle). Returns a promise resolving once prepared.
 */
export function registerAddon(addon) {
  if (!addon?.name) throw new TypeError('registerAddon: an addon needs a name');
  const hit = _ready.get(addon.name) ?? _pending.get(addon.name);
  if (hit) return Promise.resolve(hit);
  return _start(addon.name, async () => addon);
}

/** Fetch and prepare a built-in addon (once; later calls share the promise). */
export function loadAddon(name) {
  const ready = _ready.get(name);
  if (ready) return Promise.resolve(ready);
  const pending = _pending.get(name);
  if (pending) return pending;
  const loader = BUILTIN[name];
  if (!loader) return Promise.reject(new Error(`Unknown addon "${name}" (built-in: ${ADDONS.join(', ')})`));
  if (!isAddonEnabled(name)) return Promise.reject(new Error(`The "${name}" addon is disabled (setAddonEnabled)`));
  return _start(name, loader);
}

function _start(name, loader) {
  _errors.delete(name);
  const p = (async () => {
    const addon = await loader();
    await addon.prepare?.();
    return addon;
  })().then(
    (addon) => { _pending.delete(name); _ready.set(name, addon); notify(name); return addon; },
    (err) => { _pending.delete(name); _errors.set(name, err); notify(name); throw err; },
  );
  _pending.set(name, p);
  notify(name);
  return p;
}

/** Listen to status and enabled changes: fn(name, status). Returns an unsubscribe function. */
export function onAddonChange(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}
