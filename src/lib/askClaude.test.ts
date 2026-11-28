import { describe, expect, test } from 'vitest';
import { askClaudeUrl, cookingQuestion, versionKey } from './askClaude';

const base = { title: 'Seafood Risotto', stepNo: 3, stepTotal: 9, stepTitle: 'Add the stock', stepBody: 'Pour in **500 ml** stock and cook 18 min.', portions: 4 };

describe('cookingQuestion', () => {
  test('opened from a day: the recipe, the step on screen, and to save changes as that day’s tonight’s version', () => {
    const q = cookingQuestion({ ...base, at: { day: '2026-11-28', slot: 'dinner' } });
    expect(q).toContain('"Seafood Risotto"');
    expect(q).toContain('step 3 of 9, "Add the stock": Pour in 500 ml stock and cook 18 min.');
    expect(q).toContain('4 portions');
    expect(q).toContain('set_tonights_version for 2026-11-28 (dinner)');
    expect(q).toContain('get_recipe');
    expect(q).not.toContain('**');
  });

  test('opened from the ad-hoc plan: changes are saved on that ad-hoc meal, by its recipe title', () => {
    const q = cookingQuestion({ ...base, at: null, adhoc: true });
    expect(q).toContain('from my ad-hoc plan');
    expect(q).toContain('set_tonights_version with adhoc: "Seafood Risotto"');
    expect(q).not.toMatch(/ask me which day/);
  });

  test('opened from the library: Claude asks which day before saving anything', () => {
    const q = cookingQuestion({ ...base, at: null });
    expect(q).toMatch(/ask me which day/);
    expect(q).not.toContain('set_tonights_version for');
  });

  test('a very long step is cut short so the link still opens', () => {
    const q = cookingQuestion({ ...base, stepBody: 'x'.repeat(3000), at: null });
    expect(q.length).toBeLessThan(1500);
  });
});

test('askClaudeUrl opens a new Claude chat with the question filled in', () => {
  const url = new URL(askClaudeUrl({ ...base, at: null }));
  expect(url.origin + url.pathname).toBe('https://claude.ai/new');
  expect(url.searchParams.get('q')).toContain('Seafood Risotto');
});

test('versionKey changes when tonight’s version changes the steps or the note, and not otherwise', () => {
  const r = { versionNote: undefined as string | undefined, steps: [{ title: 'A', body: 'b' }], ingredients: [{ name: 'rice', qty: 1 }] };
  expect(versionKey(r)).toBe(versionKey({ ...r }));
  expect(versionKey(r)).not.toBe(versionKey({ ...r, versionNote: 'Yoghurt for crème fraîche' }));
  expect(versionKey(r)).not.toBe(versionKey({ ...r, steps: [{ title: 'A', body: 'c' }] }));
  expect(versionKey(r)).not.toBe(versionKey({ ...r, ingredients: [{ name: 'orzo', qty: 1 }] }));
});
