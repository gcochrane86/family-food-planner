import { buildAdhocList, isAdhoc, setAdhoc, weekMealsToPick } from './adhoc';
import { DONER, HONEY } from '../test/fixtures';
import type { AdhocItem, AdhocMeal, MealSlot, RecipeDetail, Staple } from './types';

const recipe = (id: string, title: string, base: number, ingredients: [string, number | null, string][]): RecipeDetail => ({
  id, household_id: 'h1', slug: id, title, subtitle: null, kind: 'meal', component_role: null, source: 'claude', protein: 'chicken',
  base_portions: base, reheats_well: false, freezes_well: false, toddler_ok: true, toddler_note: null, salt_per_portion_g: null,
  prep_minutes: 0, finish_minutes: 20, hands_off_minutes: 0, tags: [], equipment: [], reheat: null, hero_image_path: null,
  hero_image_source: null, status: 'active', rating: null, steps: [],
  ingredients: ingredients.map(([name, qty, unit], i) => ({ position: i + 1, group_name: null, name, qty, unit, note: null, qty_approx: false })),
});
const meal = (id: string, recipe_id: string, m: 'lunch' | 'dinner', portions: number): AdhocMeal =>
  ({ id, household_id: 'h1', recipe_id, meal: m, portions, created_at: '2026-11-19T08:00:00Z' });
const item = (name: string): AdhocItem => ({ id: `i-${name}`, household_id: 'h1', name, created_at: '2026-11-19T08:00:00Z' });

const wraps = recipe('wraps', 'Chicken wraps', 4, [['chicken breast', 400, 'g'], ['tortilla wraps', 4, ''], ['olive oil', 1, 'tbsp'], ['frozen peas', 100, 'g']]);
const curry = recipe('curry', 'Chickpea curry', 4, [['onion', 1, ''], ['canned chickpeas', 400, 'g'], ['coconut milk', 400, 'ml']]);
const recipes = new Map([['wraps', wraps], ['curry', curry]]);
const staples: Staple[] = [
  { id: 'oil', ingredient_id: 'i1', name: 'Olive oil', status: 'have' },
  { id: 'cp', ingredient_id: 'i2', name: 'Canned chickpeas', status: 'out' },
  { id: 'pap', ingredient_id: 'i3', name: 'Paprika', status: 'low' },
];

test('the same recipe as lunch and dinner adds up on one line, for both meals', () => {
  const { list } = buildAdhocList([meal('a', 'wraps', 'lunch', 2), meal('b', 'wraps', 'dinner', 4)], recipes, [], []);
  const chicken = list.find((i) => i.name === 'chicken breast')!;
  expect(chicken.qty).toBe(600);
  expect(chicken.forMeals).toEqual(['Lunch: Chicken wraps', 'Dinner: Chicken wraps']);
});

test('portions scale what is bought', () => {
  expect(buildAdhocList([meal('a', 'curry', 'dinner', 8)], recipes, [], []).list.find((i) => i.name === 'onion')!.qty).toBe(2);
});

test("what the pantry has is checked, not bought; low staples the meals don't use stay off", () => {
  const { list, check } = buildAdhocList([meal('a', 'wraps', 'dinner', 4)], recipes, staples, []);
  expect(list.map((i) => i.name)).not.toContain('olive oil');
  expect(list.map((i) => i.name)).not.toContain('Paprika');
  expect(check.map((c) => [c.name, c.forMeals])).toEqual([['Olive oil', ['Dinner: Chicken wraps']]]);
});

test('a run-out staple a meal uses is bought, and ticking it can restock the pantry', () => {
  const { list } = buildAdhocList([meal('a', 'curry', 'dinner', 4)], recipes, staples, []);
  expect(list.find((i) => i.name === 'canned chickpeas')!.staples).toEqual([{ id: 'cp', status: 'out' }]);
});

test('items added by hand go in their aisle: toothpaste after the food, before the frozen peas', () => {
  const { list } = buildAdhocList([meal('a', 'wraps', 'dinner', 4)], recipes, [], [item('toothpaste')]);
  expect(list.map((i) => i.name)).toEqual(['chicken breast', 'olive oil', 'tortilla wraps', 'toothpaste', 'frozen peas']);
  expect(list.find((i) => i.name === 'toothpaste')).toMatchObject({ key: 'extra|i-toothpaste', qty: null, forMeals: [] });
});

test('nothing planned and nothing added is an empty list', () => {
  expect(buildAdhocList([], recipes, staples, [])).toEqual({ list: [], check: [] });
});

describe('the switch is on this phone', () => {
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });
  test('off until switched on, then on', () => {
    expect(isAdhoc()).toBe(false);
    setAdhoc(true);
    expect(isAdhoc()).toBe(true);
    setAdhoc(false);
    expect(isAdhoc()).toBe(false);
  });
  test('storage that throws (private browsing) leaves the phone on the plan', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => setAdhoc(true)).not.toThrow();
    expect(isAdhoc()).toBe(false);
  });
});

describe('weekMealsToPick', () => {
  const recipes = [HONEY, DONER];
  const slot = (date: string, kind: 'lunch' | 'dinner', extra: Partial<MealSlot>): MealSlot => ({
    date, slot: kind, recipe_id: null, mode: 'cook', portions: null, guests: 0, locked: false, reason: null,
    source_date: null, routine_choice: null, cooked_at: null, portions_verdict: null, ...extra,
  });

  test("lists the week's cooked lunches and dinners by day, lunch first, at their portions", () => {
    const picks = weekMealsToPick([
      slot('2026-11-19', 'dinner', { recipe_id: HONEY.id, portions: 3.5 }),
      slot('2026-11-16', 'dinner', { recipe_id: DONER.id }),
      slot('2026-11-19', 'lunch', { recipe_id: DONER.id, portions: 2 }),
    ], recipes, 4);
    expect(picks.map((p) => [p.day, p.meal, p.title, p.portions])).toEqual([
      ['Mon', 'dinner', DONER.title, 4],
      ['Thu', 'lunch', DONER.title, 2],
      ['Thu', 'dinner', HONEY.title, 3.5],
    ]);
    expect(picks[0]).toMatchObject({ recipe_id: DONER.id, date: '2026-11-16' });
  });

  test('leaves out leftovers, reheats, eating out, breakfasts and meals with no recipe', () => {
    const picks = weekMealsToPick([
      slot('2026-11-17', 'lunch', { recipe_id: HONEY.id, mode: 'reheat' }),
      slot('2026-11-17', 'dinner', { mode: 'leftovers' }),
      slot('2026-11-18', 'dinner', { mode: 'out' }),
      slot('2026-11-18', 'lunch', {}),
      { ...slot('2026-11-18', 'lunch', { recipe_id: HONEY.id }), slot: 'breakfast' },
    ], recipes, 4);
    expect(picks).toEqual([]);
  });
});

test("an ad-hoc meal with tonight's version is bought as that version", () => {
  const version = { based_on: 'curry', note: 'Butter beans instead of chickpeas', steps: [], ingredients: [
    { group_name: null, name: 'onion', qty: 1, unit: '', note: null, changed: false },
    { group_name: null, name: 'butter beans', qty: 400, unit: 'g', note: null, changed: true },
    { group_name: null, name: 'coconut milk', qty: 400, unit: 'ml', note: null, changed: false },
  ] };
  const { list } = buildAdhocList([{ ...meal('a', 'curry', 'dinner', 4), version }], recipes, [], []);
  const names = list.map((i) => i.name);
  expect(names).toContain('butter beans');
  expect(names).not.toContain('canned chickpeas');
});
