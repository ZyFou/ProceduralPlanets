import { useEffect, useState } from 'react';
import { addonStatus, isAddonEnabled, loadAddon, onAddonChange, setAddonEnabled } from '../engine/addons.js';

// ============================================================================
// The studio's addon choices (Addons page): which addons are switched off,
// kept in this browser. Applied before any planet is created (main.jsx).
// ============================================================================

const KEY = 'pp.addons.disabled';

function readDisabled() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((n) => typeof n === 'string') : [];
  } catch {
    return [];
  }
}

/** Switch off the addons the user switched off last time. */
export function applyAddonPrefs() {
  for (const name of readDisabled()) setAddonEnabled(name, false);
}

/** Switch an addon on (and fetch it now) or off, and remember the choice. */
export function chooseAddon(name, enabled) {
  setAddonEnabled(name, enabled);
  const disabled = new Set(readDisabled());
  if (enabled) disabled.delete(name); else disabled.add(name);
  try { localStorage.setItem(KEY, JSON.stringify([...disabled])); } catch { /* this session only */ }
  if (enabled) fetchAddon(name);
}

/** Fetch an enabled addon now (errors show through its status). */
export function fetchAddon(name) {
  loadAddon(name).catch(() => {});
}

/** { status, enabled } of an addon, live. */
export function useAddon(name) {
  const read = () => ({ status: addonStatus(name), enabled: isAddonEnabled(name) });
  const [state, setState] = useState(read);
  useEffect(() => {
    setState(read());
    return onAddonChange((n) => { if (n === name) setState(read()); });
  }, [name]);
  return state;
}
