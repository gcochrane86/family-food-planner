// Recipes added with no signal (in a shop, say): adding one opens the Claude app, which needs signal, so what was
// typed is kept on this phone until it can be sent. One tap on the Recipes tab sends it, as Add a recipe does.
import { useEffect, useState, useSyncExternalStore } from 'react';

export interface ToAdd { id: string; ask: string; label: string; at: string }

const KEY = 'ffp.recipesToAdd';
const listeners = new Set<() => void>();
let raw: string | null = null;
let list: ToAdd[] = [];

function read(): ToAdd[] {
  let now: string | null = null;
  try { now = localStorage.getItem(KEY); } catch { /* blocked */ }
  if (now !== raw) {
    raw = now;
    try { list = now ? JSON.parse(now) as ToAdd[] : []; } catch { list = []; }
  }
  return list;
}
function write(next: ToAdd[]) {
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* blocked: nothing kept */ }
  listeners.forEach((l) => l());
}

/** Keeps a recipe to send to Claude later. `label` is what the list shows (the link, or what was asked for). */
export function saveToAdd(ask: string, label: string): void {
  write([...read(), { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, ask, label: label.slice(0, 120), at: new Date().toISOString() }]);
}
export function removeToAdd(id: string): void { write(read().filter((x) => x.id !== id)); }

export function useRecipesToAdd(): ToAdd[] {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, read, read);
}

/** Whether the phone says it has a connection, kept up to date. */
export function useOnline(): boolean {
  const [on, setOn] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOn(navigator.onLine);
    window.addEventListener('online', up);
    window.addEventListener('offline', up);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', up); };
  }, []);
  return on;
}
