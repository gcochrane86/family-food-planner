import { describe, expect, test } from 'vitest';
import { cookedMakes, mergeMakes, nextMake, weekEats, weekMakes } from './weekEats';
import type { MealSlot, PlanWeek, Recipe, Settings } from './types';

const week = { id: 'w', week_start: '2026-11-16', days: 7, prep_days: [6] } as PlanWeek;
const slot = (date: string, kind: string, reason: string | null, extra: Partial<MealSlot> = {}) =>
  ({ plan_week_id: 'w', date, slot: kind, mode: kind === 'lunch' ? 'packed' : 'routine', recipe_id: null, reason, routine_choice: null, ...extra }) as MealSlot;
const slots = [slot('2026-11-16', 'breakfast', 'Overnight oats'), slot('2026-11-16', 'lunch', 'Packed lunch'), slot('2026-11-17', 'breakfast', 'Overnight oats')];
const recipes = [{ id: 'egg', slug: 'boiled-egg', kind: 'snack', keeps_days: 5, toddler_ok: true }] as Recipe[];
const settings = { meal_partners: { 'Overnight oats': { a: [{ recipe: 'boiled-egg', qty: 2 }], b: [{ recipe: 'boiled-egg', qty: 1 }] } } } as unknown as Settings;

describe("a week's eats and makes", () => {
  test("eats are the partners only (each person's stored snacks are no longer used); makes add them up on the Sunday before", () => {
    const stored = [{ id: 'e1', date: '2026-11-17', slot: 'snack_pm' as const, member_id: 'a', recipe_id: 'egg', qty: 1, make_date: '2026-11-15' }];
    const eats = weekEats({ week, slots, eats: stored }, settings, recipes);
    expect(eats).toHaveLength(4);
    expect(eats.every((e) => e.partner)).toBe(true);
    expect(weekMakes({ week, slots, eats: stored }, settings, recipes)).toEqual([
      expect.objectContaining({ plan_week_id: 'w', date: '2026-11-15', slot: 'snack', mode: 'cook', recipe_id: 'egg', portions: 6 }),
    ]);
  });

  test("the week's snack list makes each snack on its day, at its batches", () => {
    const lib = [...recipes, { id: 'oat', slug: 'oatcakes', kind: 'snack', base_portions: 12, keeps_days: 7 }] as Recipe[];
    const makes = weekMakes({ week, slots: [], snacks: [{ recipe_id: 'oat', make_date: '2026-11-18', batches: 2 }] }, {} as Settings, lib);
    expect(makes).toEqual([expect.objectContaining({ plan_week_id: 'w', date: '2026-11-18', slot: 'snack', mode: 'cook', recipe_id: 'oat', portions: 24 })]);
  });

  test('no week, nothing to eat', () => {
    expect(weekEats({ week: null, slots: [] }, settings, recipes)).toEqual([]);
  });
});

describe('review fixes', () => {
  test("a draft counts the partners Claude proposed with it, over the saved ones", () => {
    const draft = { ...week, status: 'draft', new_partners: { 'Overnight oats': { a: [{ recipe: 'boiled-egg', qty: 3 }] } } } as PlanWeek;
    const eats = weekEats({ week: draft, slots }, settings, recipes).filter((e) => e.member_id === 'a');
    expect(eats.map((e) => e.qty)).toEqual([3, 3]);
    expect(weekEats({ week: { ...draft, status: 'approved' }, slots }, settings, recipes).filter((e) => e.member_id === 'a').map((e) => e.qty)).toEqual([2, 2]);
  });

  test("a person who's no longer in the household has no partners", () => {
    expect(weekEats({ week, slots }, settings, recipes, ['b']).map((e) => e.member_id)).toEqual(['b', 'b']);
  });
});

test("a recipe made on a day for two weeks is one make in Today's cooking", () => {
  const slot = (portions: number, wk: string) => ({ plan_week_id: wk, date: '2026-11-15', slot: 'snack', mode: 'cook', recipe_id: 'egg', portions } as MealSlot);
  expect(mergeMakes([slot(4, 'a'), slot(5, 'b'), { ...slot(2, 'b'), recipe_id: 'balls' }]).map((m) => [m.recipe_id, m.portions])).toEqual([['egg', 9], ['balls', 2]]);
});

describe('snacks from any recipe, and quick snacks', () => {
  const oats = { id: 'oats', slug: 'baked-oats', kind: 'component', snack_ok: true, snack_portions: 8, base_portions: 4, keeps_days: 3 } as unknown as Recipe;
  const apple = { id: 'apple', slug: 'apple-almonds', kind: 'snack', quick: true, base_portions: 1 } as unknown as Recipe;
  const list = [{ recipe_id: 'oats', make_date: '2026-11-15', batches: 1 }, { recipe_id: 'apple', make_date: '2026-11-18', batches: 2 }];
  test("a recipe that can be a snack is made in recipe portions; a quick snack is bought but never made", () => {
    const makes = weekMakes({ week, slots: [], snacks: list }, {} as Settings, [...recipes, oats, apple]);
    expect(makes.map((m) => [m.recipe_id, m.portions])).toEqual([['oats', 4], ['apple', 2]]);
    expect(cookedMakes(makes, [...recipes, oats, apple]).map((m) => m.recipe_id)).toEqual(['oats']);
  });
});

describe('nextMake: the make a snack recipe is opened at', () => {
  const make = (date: string, recipe_id: string, portions: number) => ({ date, slot: 'snack', mode: 'cook', recipe_id, portions }) as MealSlot;
  const makes = [make('2026-11-15', 'balls', 3), make('2026-11-16', 'balls', 14), make('2026-11-16', 'balls', 2), make('2026-11-19', 'balls', 6), make('2026-11-16', 'oat', 8)];

  test("today's make (all of it, both weeks it feeds) when there is one", () => {
    expect(nextMake(makes, 'balls', '2026-11-16')).toMatchObject({ date: '2026-11-16', portions: 16 });
  });
  test('else the next one', () => {
    expect(nextMake(makes, 'balls', '2026-11-17')).toMatchObject({ date: '2026-11-19', portions: 6 });
  });
  test('none left', () => {
    expect(nextMake(makes, 'balls', '2026-11-20')).toBeNull();
  });
});

describe("partners' snacks are made in whole batches", () => {
  const w = { ...week, prep_days: [0] } as PlanWeek;
  const oats = [slot('2026-11-17', 'breakfast', 'Overnight oats')];
  // n people each have one of `recipe` with their overnight oats on Tuesday.
  const partners = (n: number, recipe = 'balls') => ({ meal_partners: { 'Overnight oats': Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}`, [{ recipe, qty: 1 }]])) } }) as unknown as Settings;
  const lib = [
    { id: 'balls', slug: 'balls', kind: 'snack', base_portions: 20, keeps_days: 7, toddler_ok: true },
    { id: 'oats', slug: 'oats', kind: 'meal', snack_ok: true, base_portions: 4, keeps_days: 3, toddler_ok: true },
  ] as Recipe[];
  const makesFor = (n: number, recipe = 'balls', library = lib) => weekMakes({ week: w, slots: oats }, partners(n, recipe), library);

  test('14 balls needed makes the whole 20', () => {
    expect(makesFor(14)[0]).toMatchObject({ recipe_id: 'balls', portions: 20 });
  });
  test('a batch size read as text still counts', () => {
    const textLib = lib.map((r) => (r.id === 'balls' ? { ...r, base_portions: '20' as unknown as number } : r));
    expect(makesFor(1, 'balls', textLib)[0].portions).toBe(20);
  });
  test('more than a batch makes two', () => {
    expect(makesFor(26)[0].portions).toBe(40);
  });
  test('meals that can be snacks are not rounded', () => {
    expect(makesFor(2, 'oats')[0].portions).toBeLessThan(4);
  });
  test('one make feeding two weeks is still one batch when merged', () => {
    expect(mergeMakes([...makesFor(3), ...makesFor(4)])[0].portions).toBe(20);
  });
});
