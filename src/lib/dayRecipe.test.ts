import { beforeEach, expect, test, vi } from 'vitest';
import { adhocParam, dayQuery, loadDayRecipe } from './dayRecipe';
import { HONEY } from '../test/fixtures';
import { fakeRepo, type FakeRepo } from '../test/fakeRepo';

const h = vi.hoisted(() => ({ repo: null as unknown as FakeRepo }));
vi.mock('./repo', () => ({ get repo() { return h.repo; } }));
beforeEach(() => { h.repo = fakeRepo(); h.repo.getRecipe.mockResolvedValue(HONEY); });

const version = { based_on: HONEY.id, note: 'Turkey instead of chicken', ingredients: HONEY.ingredients.map((i) => ({ ...i, changed: false })), steps: HONEY.steps.map((s) => ({ ...s, changed: false })) };

test("opened from the ad-hoc plan, the recipe carries that meal's tonight's version", async () => {
  h.repo.listAdhoc.mockResolvedValue({ meals: [{ id: 'm1', household_id: 'h1', recipe_id: HONEY.id, meal: 'dinner', portions: 4, created_at: 'x', version }], items: [], ticks: new Map() });
  const r = await loadDayRecipe(HONEY.id, 'h1', null, 'm1');
  expect(r?.versionNote).toBe('Turkey instead of chicken');
});

test('another ad-hoc meal, or one without a version, is the saved recipe', async () => {
  h.repo.listAdhoc.mockResolvedValue({ meals: [{ id: 'm2', household_id: 'h1', recipe_id: 'other', meal: 'dinner', portions: 4, created_at: 'x', version }], items: [], ticks: new Map() });
  expect((await loadDayRecipe(HONEY.id, 'h1', null, 'm2'))?.versionNote).toBeUndefined();
});

test('adhocParam reads the meal from the link; dayQuery keeps it with the link', () => {
  expect(adhocParam(new URLSearchParams('adhoc=6d3bdcfb-26e0-420e-8b0c-05e1c193c670'))).toBe('6d3bdcfb-26e0-420e-8b0c-05e1c193c670');
  expect(adhocParam(new URLSearchParams('adhoc=<script>'))).toBeNull();
  expect(dayQuery(null, 'm1')).toBe('adhoc=m1');
  expect(dayQuery({ day: '2026-11-30', slot: 'dinner' })).toBe('day=2026-11-30&slot=dinner');
  expect(dayQuery(null)).toBe('');
});
