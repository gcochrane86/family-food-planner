import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { lastsUntil } from '../../../supabase/functions/_shared/weekSnacks.ts';
import type { Recipe, WeekSnack } from '../../lib/types';
import type { WeekState } from './useWeek';

const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const batchWord = (n: number) => `${String(n).replace('.5', '½').replace(/^0½$/, '½')} batch${n === 1 || n === 0.5 ? '' : 'es'}`;

/** A day's short name, with the date when the week has two of that day (the Sunday before and the week's own). */
export function snackDayLabel(date: string, days: string[]): string {
  const same = days.filter((d) => dow(d) === dow(date));
  return same.length > 1 ? `${SHORT[dow(date)]} ${Number(date.slice(8))}` : SHORT[dow(date)];
}

/** The Snacks tile in the week grid: this week's snacks and the day each is made (or bought); a tap opens the list. */
export function SnacksTile({ w, onOpen }: { w: WeekState; onOpen: () => void }) {
  const byRecipe = new Map<string, WeekSnack[]>();
  for (const s of [...w.weekSnacks].sort((a, b) => a.make_date.localeCompare(b.make_date))) byRecipe.set(s.recipe_id, [...(byRecipe.get(s.recipe_id) ?? []), s]);
  return (
    <button type="button" onClick={onOpen} aria-label="Snacks"
      className="grid min-w-0 content-start gap-2 rounded-[22px] bg-surface p-3.5 text-left shadow-sm md:min-h-[230px] md:gap-3.5 md:rounded-[26px] md:p-5">
      <span className="font-bold text-accent md:text-xl">Snacks</span>
      {byRecipe.size ? (
        <ul className="m-0 grid list-none gap-1 p-0 text-[13.5px] leading-snug md:text-lg">
          {[...byRecipe].map(([id, makes]) => (
            <li key={id}>{w.recipes.get(id)?.title ?? 'A snack'} · {makes.map((m) => snackDayLabel(m.make_date, w.snackDays)).join(', ')}</li>
          ))}
        </ul>
      ) : <span className="text-[13.5px] text-muted md:text-lg">None picked yet</span>}
      <span className="text-sm font-semibold text-accent">{byRecipe.size ? 'Change ›' : 'Pick snacks ›'}</span>
    </button>
  );
}

/** "This week's snacks": every snack recipe, with the days it's made (or, quick, bought) and how many batches. In
 *  approve mode (before a draft is approved) its footer approves the week. */
export default function SnackSheet({ w, onClose, onApprove }: { w: WeekState; onClose: () => void; onApprove?: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const title = "This week's snacks";
  // Picked ones first, then the rest, each by name.
  const picked = (r: Recipe) => w.weekSnacks.some((s) => s.recipe_id === r.id);
  const list = [...w.snackRecipes].sort((a, b) => Number(picked(b)) - Number(picked(a)) || a.title.localeCompare(b.title));
  const run = async (key: string, job: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key);
    try { await job(); } finally { setBusy(null); }
  };

  return createPortal(
    <div className="fixed inset-0 z-30 grid items-end justify-items-center bg-black/45 md:items-center"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className="grid max-h-[88%] w-full max-w-[560px] gap-3 overflow-auto rounded-t-3xl bg-bg pt-2.5 gutter pb-[calc(20px+env(safe-area-inset-bottom,0px))] md:rounded-3xl">
        <span className="h-1.5 w-10 justify-self-center rounded-full bg-line" aria-hidden />
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-bold">{title}</h2>
          <button ref={close} type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full bg-surface-2 text-lg">×</button>
        </div>
        <p className="m-0 text-sm text-muted">Tick the days to make each snack. Everything's made for the family, for anyone to have.</p>
        {w.saveError && <p role="alert" className="m-0 text-sm font-semibold text-warn">{w.saveError}</p>}
        {!list.length && <p className="m-0 text-sm text-muted">No snacks yet: add one on the Recipes tab (Quick snack, or "Can be a snack" on a recipe).</p>}

        {list.map((r) => {
          const makes = w.weekSnacks.filter((s) => s.recipe_id === r.id).sort((a, b) => a.make_date.localeCompare(b.make_date));
          const batches = makes[0]?.batches ?? 1;
          const keeps = r.quick ? null : (r.keeps_days ?? 1);
          return (
            <section key={r.id} aria-label={r.title} className={`grid gap-2 rounded-2xl p-3.5 ${makes.length ? 'bg-accent-soft' : 'bg-surface'}`}>
              <div className="flex items-baseline justify-between gap-3">
                <b>{r.title}</b>
                <span className="text-xs text-muted">{r.quick ? 'Bought, not made' : `Keeps ${plural(keeps!, 'day')}`}</span>
              </div>
              <div role="group" aria-label={`${r.quick ? 'Buy' : 'Make'} ${r.title} on`} className="flex flex-wrap gap-1.5">
                <span className="self-center text-sm font-semibold">{r.quick ? 'Buy for' : 'Make on'}</span>
                {w.snackDays.map((d) => {
                  const on = makes.some((m) => m.make_date === d);
                  return (
                    <button key={d} type="button" aria-pressed={on} disabled={!!busy} onClick={() => void run(r.id, () => w.toggleSnackDay(r.id, d))}
                      aria-label={`${LONG[dow(d)]} ${Number(d.slice(8))}`}
                      className={`min-h-9 rounded-full border px-3 text-sm font-semibold disabled:opacity-60 ${on ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface'}`}>
                      {snackDayLabel(d, w.snackDays)}
                    </button>
                  );
                })}
              </div>
              {makes.length > 0 && (
                <>
                  <div className="flex items-center justify-between gap-3 text-sm font-semibold">
                    <span>{batchWord(batches)} {makes.length > 1 ? 'each time' : ''}</span>
                    <span className="flex items-center gap-2.5" aria-label={`Batches of ${r.title}`}>
                      <button type="button" aria-label={`Fewer batches of ${r.title}`} disabled={!!busy || batches <= 0.5}
                        onClick={() => void run(r.id, () => w.setSnackBatches(r.id, batches - 0.5))}
                        className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-surface text-lg font-bold disabled:opacity-40">−</button>
                      <button type="button" aria-label={`More batches of ${r.title}`} disabled={!!busy || batches >= 6}
                        onClick={() => void run(r.id, () => w.setSnackBatches(r.id, batches + 0.5))}
                        className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-surface text-lg font-bold disabled:opacity-40">+</button>
                    </span>
                  </div>
                  {!r.quick && (
                    <p className="m-0 text-[13px] text-muted">
                      {makes.map((m) => `Made ${LONG[dow(m.make_date)]}, lasts to ${LONG[dow(lastsUntil(m.make_date, keeps))]}`).join(' · ')}
                    </p>
                  )}
                </>
              )}
            </section>
          );
        })}

        {onApprove ? (
          <button type="button" onClick={onApprove} className="min-h-[52px] rounded-2xl bg-accent font-bold text-accent-ink">Approve week</button>
        ) : (
          <button type="button" onClick={onClose} className="min-h-[48px] rounded-2xl border border-line bg-surface font-semibold">Done</button>
        )}
      </div>
    </div>,
    document.body,
  );
}
