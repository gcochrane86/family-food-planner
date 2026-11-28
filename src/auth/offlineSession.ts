// Opening the app with no signal: signing in checks the session and the household with the server, which fails
// offline. The last session (Supabase keeps it on the device anyway) and household are used instead, so the app opens
// on its saved copies; Supabase refreshes the session itself once the signal is back.
import type { Session } from '@supabase/supabase-js';
import { isNetworkError } from '../lib/offline/offline';

const KEY = 'ffp.household';

/** Remembers whose household this phone signed in to. */
export function rememberHousehold(userId: string, householdId: string | null): void {
  try {
    if (householdId) localStorage.setItem(KEY, JSON.stringify({ userId, householdId }));
    else localStorage.removeItem(KEY);
  } catch { /* storage blocked: no offline sign-in */ }
}

function savedSession(): Session | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (!/^sb-.+-auth-token$/.test(k)) continue;
      const s = JSON.parse(localStorage.getItem(k) ?? 'null') as Session | null;
      if (s?.access_token && s.user?.id) return s;
    }
  } catch { /* nothing usable */ }
  return null;
}

/** The session and household to open with when signing in failed for lack of signal; null otherwise. */
export function offlineSignIn(error: unknown, session: Session | null): { session: Session; householdId: string } | null {
  const offline = isNetworkError(error) || (typeof navigator !== 'undefined' && navigator.onLine === false);
  if (!offline) return null;
  const s = session ?? savedSession();
  if (!s) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { userId: string; householdId: string } | null;
    return saved && saved.userId === s.user.id ? { session: s, householdId: saved.householdId } : null;
  } catch { return null; }
}
