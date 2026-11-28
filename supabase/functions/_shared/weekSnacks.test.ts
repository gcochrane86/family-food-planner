import { describe, expect, test } from 'vitest';
import { parseWeekSnacks, snackDays, snackMakeSlots, snacksAbout, lastsUntil } from './weekSnacks.ts';

const pool = new Map([
  ['oatcakes', { id: 'oatcakes', slug: 'oatcakes', keeps_days: 7, quick: false }],
  ['homemade oatcakes', { id: 'oatcakes', slug: 'oatcakes', keeps_days: 7, quick: false }],
  ['hummus', { id: 'hummus', slug: 'hummus', keeps_days: 1, quick: false }],
]);
const ctx = { weekStart: '2026-11-30', days: 5, snacks: pool };

describe('parseWeekSnacks', () => {
  test("Claude's list: by slug or title, batches default 1", () => {
    expect(parseWeekSnacks([{ recipe: 'Homemade Oatcakes', make_date: '2026-11-29' }, { recipe: 'hummus', make_date: '2026-12-02', batches: 2 }], ctx)).toEqual([
      { recipe_id: 'oatcakes', make_date: '2026-11-29', batches: 1 }, { recipe_id: 'hummus', make_date: '2026-12-02', batches: 2 },
    ]);
    expect(parseWeekSnacks(null, ctx)).toEqual([]);
  });
  test('words Claude can act on for a wrong recipe, day, batches or a repeat', () => {
    expect(() => parseWeekSnacks({}, ctx)).toThrow('"snacks" must be a list');
    expect(() => parseWeekSnacks([{ recipe: 'crisps', make_date: '2026-11-30' }], ctx)).toThrow(/No snack recipe "crisps"/);
    expect(() => parseWeekSnacks([{ recipe: 'hummus', make_date: '2026-12-05' }], ctx)).toThrow(/2026-12-05 isn't a day to make snacks for this week.*2026-11-29/);
    expect(() => parseWeekSnacks([{ recipe: 'hummus', make_date: '2026-11-30', batches: 7 }], ctx)).toThrow(/batches/);
    expect(() => parseWeekSnacks([{ recipe: 'hummus', make_date: '2026-11-30' }, { recipe: 'hummus', make_date: '2026-11-30' }], ctx)).toThrow(/twice/);
  });
});

test('snackDays: the Sunday before, then the week', () => {
  expect(snackDays('2026-11-30', 3)).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
});

const recipes = new Map([
  ['oatcakes', { base_portions: 12, keeps_days: 7, quick: false }],
  ['hummus', { base_portions: 4, keeps_days: 1, quick: false }],
  ['apple', { base_portions: 1, keeps_days: null, quick: true }],
]);

test('snackMakeSlots: each make is batches × the recipe, on its make day', () => {
  expect(snackMakeSlots([{ recipe_id: 'oatcakes', make_date: '2026-11-29', batches: 1 }, { recipe_id: 'hummus', make_date: '2026-12-01', batches: 1.5 }], recipes)).toEqual([
    { date: '2026-11-29', slot: 'snack', mode: 'cook', recipe_id: 'oatcakes', portions: 12, reason: 'Snack', source_date: null },
    { date: '2026-12-01', slot: 'snack', mode: 'cook', recipe_id: 'hummus', portions: 6, reason: 'Snack', source_date: null },
  ]);
});

test('snacksAbout: made on or before the day and still keeping; a quick snack only on its day', () => {
  const list = [
    { recipe_id: 'oatcakes', make_date: '2026-11-29', batches: 1 }, { recipe_id: 'hummus', make_date: '2026-12-01', batches: 1 },
    { recipe_id: 'apple', make_date: '2026-12-02', batches: 1 },
  ];
  expect(snacksAbout('2026-11-29', list, recipes).map((s) => s.recipe_id)).toEqual(['oatcakes']);
  expect(snacksAbout('2026-12-01', list, recipes).map((s) => s.recipe_id)).toEqual(['oatcakes', 'hummus']);
  expect(snacksAbout('2026-12-02', list, recipes).map((s) => s.recipe_id)).toEqual(['oatcakes', 'apple']);
  expect(snacksAbout('2026-12-06', list, recipes).map((s) => s.recipe_id)).toEqual([]);
});

test('lastsUntil: the last day it keeps', () => {
  expect(lastsUntil('2026-11-29', 7)).toBe('2026-12-05');
  expect(lastsUntil('2026-12-01', 1)).toBe('2026-12-01');
  expect(lastsUntil('2026-12-01', null)).toBe('2026-12-01');
});
