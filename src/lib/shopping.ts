import { applyVersion } from '../../supabase/functions/_shared/slotVersion.ts';
import { parseRoastChoice, roastPartSlugs } from './roastModel';
import { isBatchIngredient, parseBatch } from './batch';
import { leftoverLunchPortions } from './weekSummary';
import { coveringStaple, pantryLabel, words } from './recipes';
import { aisle, isFresh, isTapWater, measureOf, sameThing } from './aisles';
import type { OtherShop, MealSlot, PlanWeek, RecipeDetail, Staple, WeeklyBasic } from './types';

export interface ShopItem {
  key: string;
  name: string;
  qty: number | null;
  unit: string;
  approx: boolean;
  forMeals: string[];
  neededBy: string;
  /** Bought at another shop (the fishmonger, the farm shop) rather than Sainsbury's. */
  shop?: string;
  /** The cupboard items (low or run out) this line restocks: ticking it marks them "have". */
  staples?: { id: string; status: 'low' | 'out' }[];
}

/** A cupboard item the week's cooking uses that the pantry says you have: checked before the shop ("Got it" or
 *  "Need it") rather than bought. */
export interface CupboardCheck {
  stapleId: string;
  name: string;
  amounts: { qty: number | null; unit: string; approx: boolean }[];
  forMeals: string[];
  neededBy: string;
}

/** Whether an item is one of a shop's: every word of one of its "buys" is in the item's name. */
function shopBuys(shop: OtherShop, name: string): boolean {
  const have = new Set(words(name));
  return shop.buys.some((b) => { const w = words(b); return w.length > 0 && w.every((x) => have.has(x)); });
}

/** A tick belongs to an item at a quantity: if the amount changes (guests, swaps), the line needs buying again.
 *  Used by the Shop tab and the basket tool, so they always agree on what's already bought. */
export const tickKey = (item: Pick<ShopItem, 'key' | 'qty'>) =>
  (item.qty === null ? item.key : `${item.key}@${Math.round(item.qty * 100) / 100}`);

type WeekData = { week: PlanWeek | null; slots: MealSlot[] };
/** Which week the shopping list is for: next week once approved, otherwise this week if approved. */
export function pickShoppingWeek<A extends WeekData, B extends WeekData>(next: A, current: B): A | B | null {
  if (next.week?.status === 'approved') return next;
  if (current.week?.status === 'approved') return current;
  return null;
}

const SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const weekdayIndex = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

/**
 * The week's shopping, worked out from the planned dinners (scaled to their portions, guests included)
 * minus cupboard staples you have, plus staples that are low or out. With two shops a week, anything
 * first needed Monday to Wednesday comes in Sunday's delivery and the rest in Tuesday's.
 */
export function buildShoppingList(
  slots: MealSlot[], recipes: Map<string, RecipeDetail>, staples: Staple[], shopsPerWeek: 1 | 2, basics: WeeklyBasic[] = [],
  elsewhere: { shops: OtherShop[]; weekStart: string } = { shops: [], weekStart: '' },
  /** Cupboard items you said you need this week ("Need it"): bought as run out, even once ticking restocks them. */
  needed: Set<string> = new Set(),
): { sun: ShopItem[]; tue: ShopItem[]; others: { name: string; day: number | null; items: ShopItem[] }[]; check: CupboardCheck[] } {
  // Other shops in use this week: always, or (for "some weeks" shops) the weeks you've said you're going.
  const shops = elsewhere.shops.filter((s) => !s.sometimes || s.weeks.includes(elsewhere.weekStart));
  // A staple that's also a weekly basic (e.g. eggs) is bought every week anyway, so recipes still add theirs.
  const basicNames = new Set(basics.map((b) => words(b.name).join(' ')));
  const have = staples.filter((s) => s.status === 'have' && !needed.has(s.id) && !basicNames.has(words(s.name).join(' ')));
  const checks = new Map<string, CupboardCheck>();
  const items = new Map<string, ShopItem>();
  // The week's first day: a snack made the Sunday before it comes with the first (Sunday) delivery.
  const firstDay = slots.filter((s) => s.slot === 'breakfast' || s.slot === 'lunch' || s.slot === 'dinner').map((s) => s.date).sort()[0] ?? '';
  const beforeWeek = new Set(slots.filter((s) => firstDay && s.date < firstDay).map((s) => s.date));

  const add = (recipe: RecipeDetail, factor: number, meal: string, slot: MealSlot) => {
    const batch = parseBatch(recipe.batch);
    for (const ing of recipe.ingredients) {
      if (isTapWater(ing.name)) continue;
      // The batch part comes from the freezer, or is made several times over to freeze the rest.
      const inBatch = !!batch && isBatchIngredient(recipe, ing);
      if (inBatch && (slot.batch === 'frozen' || slot.batch === 'frozen_ok')) continue;
      const times = inBatch && slot.batch === 'make' ? batch!.makes : 1;
      // In the cupboard (says the pantry): checked before the shop, not bought.
      const staple = coveringStaple(ing.name, have);
      if (staple) {
        const check = checks.get(staple.id) ?? { stapleId: staple.id, name: staple.name, amounts: [], forMeals: [], neededBy: slot.date };
        checks.set(staple.id, check);
        const qty = ing.qty === null ? null : ing.qty * factor * times;
        const same = check.amounts.find((a) => a.unit === ing.unit);
        if (!same) check.amounts.push({ qty, unit: ing.unit, approx: ing.qty_approx });
        else { same.qty = same.qty === null || qty === null ? same.qty ?? qty : same.qty + qty; same.approx ||= ing.qty_approx; }
        if (!check.forMeals.includes(meal)) check.forMeals.push(meal);
        continue;
      }
      // A shop with a day (the fishmonger on Thursday) takes that day's dinners' things.
      // (Not for a snack made the Sunday before the week: that Sunday isn't the shop's day in this week.)
      const dayShop = beforeWeek.has(slot.date) ? undefined : shops.find((s) => s.day !== null && s.day === weekdayIndex(slot.date) && shopBuys(s, ing.name));
      const key = `${dayShop ? `${dayShop.name}:` : ''}${words(ing.name).join(' ')}|${ing.unit}`;
      const qty = ing.qty === null ? null : ing.qty * factor * times;
      const existing = items.get(key);
      if (!existing) {
        items.set(key, { key, name: ing.name, qty, unit: ing.unit, approx: ing.qty_approx, forMeals: [meal], neededBy: slot.date, ...(dayShop ? { shop: dayShop.name } : {}) });
        continue;
      }
      existing.qty = existing.qty === null || qty === null ? existing.qty ?? qty : existing.qty + qty;
      existing.approx ||= ing.qty_approx;
      if (!existing.forMeals.includes(meal)) existing.forMeals.push(meal);
    }
  };

  for (const slot of [...slots].sort((a, b) => a.date.localeCompare(b.date))) {
    // Snack makes (everyone's snacks and meal partners, added up): bought for the day they're made.
    if ((slot.slot === 'snack' || slot.slot === 'snack_am' || slot.slot === 'snack_pm') && slot.mode === 'cook' && slot.recipe_id) {
      const r = recipes.get(slot.recipe_id);
      if (!r) continue;
      add(r, (slot.portions ?? r.base_portions) / r.base_portions, `${SHORT[weekdayIndex(slot.date)]} snack: ${r.title}`, slot);
      continue;
    }
    // A lunch cooked from a recipe (shakshuka): bought at its portions. Home and leftover lunches aren't.
    if (slot.slot === 'lunch' && slot.mode === 'cook' && slot.recipe_id) {
      const r = recipes.get(slot.recipe_id);
      if (r) add(r, (slot.portions ?? r.base_portions) / r.base_portions, `${SHORT[weekdayIndex(slot.date)]} lunch: ${r.title}`, slot);
      continue;
    }
    if (slot.slot !== 'dinner' || slot.mode !== 'cook' || !slot.recipe_id) continue;
    const saved = recipes.get(slot.recipe_id);
    if (!saved) continue;
    // Tonight's version (when there is one, made from this recipe) is what gets cooked, so it's what gets bought.
    const recipe = applyVersion(saved, slot.version);
    const day = SHORT[weekdayIndex(slot.date)];
    // A roast buys its main, any other mains (Christmas ham) and every chosen side, each scaled to the people eating.
    const roast = parseRoastChoice(slot.roast);
    if (roast) {
      const bySlug = new Map([...recipes.values()].map((r) => [r.slug, r]));
      const parts = [recipe, ...roastPartSlugs(roast).map((s) => bySlug.get(s)).filter((r): r is RecipeDetail => !!r)];
      for (const part of parts) add(part, roast.people / part.base_portions, `${day} roast: ${part.title.toLowerCase()}`, slot);
      continue;
    }
    // A dinner that reheats well is cooked bigger when the next day's lunch is its leftovers.
    const factor = ((slot.portions ?? recipe.base_portions) + leftoverLunchPortions(slot, slots, recipes)) / recipe.base_portions;
    add(recipe, factor, `${day} ${recipe.title}`, slot);
  }

  const sun: ShopItem[] = [];
  const tue: ShopItem[] = [];
  for (const item of items.values()) {
    if (item.qty !== null) item.qty = Math.round(item.qty * 1000) / 1000;
    // With a top-up shop (Spar, Lidl), only fresh things needed from Thursday go on it: the rest keeps, so it comes on Sunday.
    (shopsPerWeek === 2 && !beforeWeek.has(item.neededBy) && weekdayIndex(item.neededBy) >= 3 && isFresh(item.name) ? tue : sun).push(item);
  }
  // Breakfast and lunch basics: merged into a matching line in the same delivery, otherwise added.
  const counts = (unit: string) => unit !== 'g' && unit !== 'ml';
  for (const b of [...basics].sort((x, y) => x.position - y.position)) {
    const parts: [ShopItem[], number | null][] = [];
    if (shopsPerWeek === 1 || b.delivery === 'sun') parts.push([sun, b.qty]);
    else if (b.delivery === 'tue') parts.push([tue, b.qty]);
    else if (b.qty === null) parts.push([sun, null]);
    else if (counts(b.unit)) parts.push([sun, Math.ceil(b.qty / 2)], [tue, Math.floor(b.qty / 2)]);
    else parts.push([sun, b.qty / 2], [tue, b.qty / 2]);
    const key = `${words(b.name).join(' ')}|${b.unit}`;
    for (const [list, qty] of parts) {
      if (qty === 0) continue;
      const existing = list.find((i) => i.key === key);
      if (existing) {
        existing.qty = existing.qty === null || qty === null ? existing.qty ?? qty : existing.qty + qty;
        existing.approx ||= b.approx;
        existing.forMeals.push('Breakfasts & lunches');
      } else {
        list.push({ key, name: b.name, qty, unit: b.unit, approx: b.approx, forMeals: ['Breakfasts & lunches'], neededBy: '' });
      }
    }
  }

  // Low and run-out cupboard items, and those you said you need (as run out, so unticking puts them back to that).
  for (const s of staples.filter((x) => x.status !== 'have' || needed.has(x.id)).map((x) => (needed.has(x.id) ? { ...x, status: 'out' as const } : x))) {
    const note = s.status === 'low' ? 'Cupboard: running low' : 'Cupboard: run out';
    // Already on the list (from a recipe or a basic)? Note it there rather than adding a second line.
    const covered = [...sun, ...tue].find((i) => pantryLabel(i.name, [{ ...s, status: 'have' }]) === 'In pantry');
    const staple = { id: s.id, status: s.status as 'low' | 'out' };
    if (covered) {
      covered.forMeals.push(note);
      covered.staples = [...(covered.staples ?? []), staple];
      continue;
    }
    sun.push({
      key: `staple|${s.id}`, name: s.name, qty: null, unit: '', approx: false,
      forMeals: [note], neededBy: '', staples: [staple],
    });
  }
  // The same thing twice (milk in ml and in tbsp, and the whole-milk basic) becomes one line.
  for (const list of [sun, tue]) list.splice(0, list.length, ...mergeSame(list));
  // Shops with no fixed day (the farm shop) take their things from either delivery, basics and staples included.
  const others = shops.map((shop) => ({ name: shop.name, day: shop.day, items: [] as ShopItem[] }));
  for (const list of [sun, tue]) {
    for (const item of [...list]) {
      const shop = item.shop ? shops.find((s) => s.name === item.shop) : shops.find((s) => s.day === null && shopBuys(s, item.name));
      if (!shop) continue;
      list.splice(list.indexOf(item), 1);
      others.find((o) => o.name === shop.name)!.items.push({ ...item, shop: shop.name });
    }
  }
  // In the order you walk the shop (a stable sort, so each part keeps the order the dinners came in).
  const walk = (list: ShopItem[]) => list.sort((a, b) => aisle(a.name) - aisle(b.name));
  const check = [...checks.values()].map((c) => ({ ...c, amounts: c.amounts.map((a) => ({ ...a, qty: a.qty === null ? null : Math.round(a.qty * 1000) / 1000 })) }));
  return { sun: walk(sun), tue: walk(tue), others: others.filter((o) => o.items.length).map((o) => ({ ...o, items: walk(o.items) })), check };
}

export { aisle };

/** Lines for the same thing (by sameThing, and the same shop) whose units add up become one line. It keeps the
 *  weekly basic's line when there is one (its saved Sainsbury's product is under that key), else the biggest. */
function mergeSame(list: ShopItem[]): ShopItem[] {
  const groups = new Map<string, ShopItem[]>();
  for (const item of list) {
    const k = `${item.shop ?? ''}|${sameThing(item.name)}|${measureOf(item.name, item.unit)[0]}`;
    groups.set(k, [...(groups.get(k) ?? []), item]);
  }
  const merged = new Map<ShopItem, ShopItem>();
  for (const group of groups.values()) {
    if (group.length < 2 || group.some((i) => i.key.startsWith('staple|'))) continue;
    const base = (i: ShopItem) => (i.qty ?? 0) * measureOf(i.name, i.unit)[1];
    const keep = group.find((i) => i.forMeals.includes('Breakfasts & lunches')) ?? [...group].sort((a, b) => base(b) - base(a))[0];
    const total = group.some((i) => i.qty !== null) ? group.reduce((n, i) => n + base(i), 0) / measureOf(keep.name, keep.unit)[1] : null;
    const line: ShopItem = {
      ...keep, qty: total === null ? null : Math.round(total * 1000) / 1000, approx: group.some((i) => i.approx),
      forMeals: [...new Set([keep, ...group.filter((i) => i !== keep)].flatMap((i) => i.forMeals))],
      neededBy: group.map((i) => i.neededBy).filter(Boolean).sort()[0] ?? '',
    };
    const staples = group.flatMap((i) => i.staples ?? []);
    if (staples.length) line.staples = staples; else delete line.staples;
    for (const i of group) merged.set(i, line);
  }
  return [...new Set(list.map((i) => merged.get(i) ?? i))];
}

/** The delivery that brings what's needed on a day: with two shops a week, Sunday's for the Sunday before the week to
 *  Wednesday, Tuesday's for Thursday on; with one shop, Sunday's. */
export function deliveryFor(date: string, weekStart: string, shopsPerWeek: number): 'sun' | 'tue' {
  return shopsPerWeek === 2 && date >= weekStart && weekdayIndex(date) >= 3 ? 'tue' : 'sun';
}
