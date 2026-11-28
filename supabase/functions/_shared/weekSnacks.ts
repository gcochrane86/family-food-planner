// The week's snacks as a family list (docs/superpowers/specs/2026-11-28-snack-list-design.md): what's made (or, for a
// quick snack, bought) on which day and how many batches, for anyone to have. Pure: shared by the app, the connector
// and the Mac.
import { addDays } from './planner.ts';

export interface WeekSnack {
  id?: string;
  recipe_id: string;
  make_date: string;
  batches: number;
  /** Who put it on the week: Claude's plan, or the household (kept on a replan). */
  added_by?: 'claude' | 'household';
}
type Pool = Map<string, { id: string; slug: string; keeps_days: number | null; quick: boolean }>;
type Info = { base_portions: number; keeps_days?: number | null; quick?: boolean };

/** The days a week's snacks can be made: the Sunday before (for Monday on), then each day of the week. */
export const snackDays = (weekStart: string, days: number) => [addDays(weekStart, -1), ...Array.from({ length: days }, (_, i) => addDays(weekStart, i))];

/** The last day a snack made on `makeDate` keeps to (the make day itself when it keeps a day, or isn't known). */
export const lastsUntil = (makeDate: string, keepsDays: number | null | undefined) => addDays(makeDate, Math.max(1, keepsDays ?? 1) - 1);

/** Claude's snack list, `[{ recipe, make_date, batches }]`, checked. `snacks` is keyed by slug and lower-case title;
 *  recipe_id is the pool's id (a slug for a new recipe, until the save resolves it). */
export function parseWeekSnacks(raw: unknown, ctx: { weekStart: string; days: number; snacks: Pool }): WeekSnack[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error('"snacks" must be a list');
  const days = snackDays(ctx.weekStart, ctx.days);
  const seen = new Set<string>();
  return raw.map((s: Record<string, unknown>) => {
    const name = String(s?.recipe ?? '').trim();
    const r = ctx.snacks.get(name.toLowerCase());
    if (!r) throw new Error(`No snack recipe "${name}". Use one from snackRecipes, or add it as a new recipe with kind "snack".`);
    const make = String(s?.make_date ?? '');
    if (!days.includes(make)) throw new Error(`${make || 'A snack with no make_date'} isn't a day to make snacks for this week. Use one of ${days.join(', ')}.`);
    const batches = s?.batches == null ? 1 : Number(s.batches);
    if (!Number.isFinite(batches) || batches < 0.5 || batches > 6) throw new Error(`${r.slug}: batches must be from 0.5 to 6`);
    const key = `${r.id}|${make}`;
    if (seen.has(key)) throw new Error(`${r.slug} is made twice on ${make}: give it more batches instead`);
    seen.add(key);
    return { recipe_id: r.id, make_date: make, batches: Math.round(batches * 10) / 10 };
  });
}

/** The makes: each snack on its make day, at batches × the recipe, as slots that shopping and Today's cooking read. */
export function snackMakeSlots(snacks: WeekSnack[], recipes: Map<string, Info>): { date: string; slot: 'snack'; mode: 'cook'; recipe_id: string; portions: number; reason: string; source_date: null }[] {
  return snacks.filter((s) => recipes.has(s.recipe_id)).map((s) => ({
    date: s.make_date, slot: 'snack' as const, mode: 'cook' as const, recipe_id: s.recipe_id,
    portions: Math.round(s.batches * Number(recipes.get(s.recipe_id)!.base_portions) * 100) / 100, reason: 'Snack', source_date: null,
  })).sort((a, b) => a.date.localeCompare(b.date) || a.recipe_id.localeCompare(b.recipe_id));
}

/** The snacks there are on a day: made on or before it and still keeping (a quick snack, bought for its day, only then). */
export function snacksAbout(date: string, snacks: WeekSnack[], recipes: Map<string, Omit<Info, 'base_portions'> & { base_portions?: number }>): WeekSnack[] {
  return snacks.filter((s) => {
    const r = recipes.get(s.recipe_id);
    if (!r) return false;
    return s.make_date <= date && date <= (r.quick ? s.make_date : lastsUntil(s.make_date, r.keeps_days));
  }).sort((a, b) => a.make_date.localeCompare(b.make_date));
}
