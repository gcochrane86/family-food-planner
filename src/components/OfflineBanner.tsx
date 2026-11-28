import { useSyncExternalStore } from 'react';
import { offline } from '../lib/repo';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** When it was saved, in words: "14:32", or "Fri 27 Nov, 14:32" for an earlier day. */
export function savedWhen(at: number, now = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  const day = (x: Date) => x.toLocaleDateString('en-GB', { timeZone: 'Europe/London' });
  return day(d) === day(new Date(now)) ? time : `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/London' })}, ${time}`;
}

/** Under the header: what's on screen is a saved copy (no signal), changes are waiting to send, or some couldn't be. */
export default function OfflineBanner() {
  const s = useSyncExternalStore(offline.subscribe, offline.status, offline.status);
  if (!s.savedAt && !s.pending && !s.dropped) return null;
  return (
    <div role="status" className="mb-3 grid gap-1 rounded-xl bg-surface-2 px-3 py-2 text-sm print:hidden">
      {s.savedAt !== null && <span><b>Offline:</b> showing what was saved at {savedWhen(s.savedAt)}.</span>}
      {s.pending > 0 && (
        <span>{plural(s.pending, 'change')} waiting to send{s.sending ? ': sending now…' : ". They'll go when there's signal."}</span>
      )}
      {s.dropped > 0 && (
        <span className="flex flex-wrap items-center gap-2 text-warn">
          {plural(s.dropped, 'change')} couldn't be saved when the signal came back, so check what you changed.
          <button type="button" onClick={offline.clearDropped} className="font-semibold underline">OK</button>
        </span>
      )}
    </div>
  );
}
