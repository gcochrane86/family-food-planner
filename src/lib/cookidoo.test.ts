import { HONEY, NEXT_WEEK } from '../test/fixtures';
import { cookidooLinks, copyText, copyTitle, copyToUse, cookidooRecipe, finishStatus, hasTm7Steps, myWeekChanges, portionsToSend, sendButton, sendPlan, settingsHtml, textHash } from './cookidoo';
import { formatQty } from './recipes';

test('only the TM7 steps are sent, with just the ingredients they use, scaled', () => {
  const c = cookidooRecipe(HONEY, 3);
  expect(c.title).toBe(HONEY.title);
  expect(c.portions).toBe(3);
  expect(c.steps).toEqual(['The night before: Chop the garlic and reduce. 12 min/Varoma/speed 2', 'Rinse the rice and start. 20 min/100°C/speed 4']);
  expect(c.ingredients).toEqual([`${formatQty(200, 'g')} basmati rice`]);
});

test('notes stay after a comma on the ingredients that are sent', () => {
  const r = { ...HONEY, steps: [{ ...HONEY.steps[1], body: 'Toss the **chicken** with the **rice**.' }] };
  expect(cookidooRecipe(r, 3).ingredients[0]).toBe(`${formatQty(600, 'g')} chicken breast or thigh, 10mm batons`);
});

test('a recipe with no TM7 steps is not for Cookidoo', () => {
  expect(hasTm7Steps(HONEY)).toBe(true);
  expect(hasTm7Steps({ ...HONEY, steps: HONEY.steps.map((s) => ({ ...s, machine: 'hob' as const })) })).toBe(false);
});

test('my week: a swapped dinner removes the old entry and adds the new', () => {
  expect(myWeekChanges([{ date: 'd1', recipeId: 'B' }], [{ date: 'd1', recipeId: 'A' }]))
    .toEqual({ add: [{ date: 'd1', recipeId: 'B' }], remove: [{ date: 'd1', recipeId: 'A' }] });
});

test('my week: unchanged days are left alone, and days no longer cooked are removed', () => {
  expect(myWeekChanges(
    [{ date: 'd1', recipeId: 'A' }, { date: 'd3', recipeId: 'C' }],
    [{ date: 'd1', recipeId: 'A' }, { date: 'd2', recipeId: 'B' }, { date: 'd3', recipeId: null }],
  )).toEqual({ add: [{ date: 'd3', recipeId: 'C' }], remove: [{ date: 'd2', recipeId: 'B' }] });
});

test('my week: only entries we added can be removed', () => {
  const current = [{ date: 'd1', recipeId: 'A' }, { date: 'd2', recipeId: null }];
  const { remove } = myWeekChanges([], current);
  for (const r of remove) expect(current).toContainEqual(r);
});

test('portionsToSend picks the larger portions when a recipe is planned twice', () => {
  const slots = NEXT_WEEK.slots.map((s) => (s.slot === 'dinner' && s.date === '2026-10-21' ? { ...s, recipe_id: 'r-honey', portions: 2 } : s));
  expect(portionsToSend(slots, 'r-honey', 6)).toBe(3);
});

test("portionsToSend includes the next day's leftover lunch, so the TM7 makes enough", () => {
  // Monday's honey chicken (3 portions, reheats well) is Tuesday's lunch too.
  expect(portionsToSend(NEXT_WEEK.slots, 'r-honey', 6, new Map([['r-honey', HONEY]]))).toBe(6);
  const sandwich = NEXT_WEEK.slots.map((s) => (s.slot === 'lunch' && s.date === '2026-10-20' ? { ...s, mode: 'routine' as const, recipe_id: null, source_date: null, routine_choice: 'Egg sandwich' } : s));
  expect(portionsToSend(sandwich, 'r-honey', 6, new Map([['r-honey', HONEY]]))).toBe(3);
});

test('portions are whole servings, and fall back to the recipe when none are planned', () => {
  const slots = NEXT_WEEK.slots.map((s) => (s.slot === 'dinner' && s.date === '2026-10-19' ? { ...s, portions: 3.5 } : s));
  expect(portionsToSend(slots, 'r-honey', 6)).toBe(4);
  const none = NEXT_WEEK.slots.map((s) => (s.slot === 'dinner' && s.date === '2026-10-19' ? { ...s, portions: null } : s));
  expect(portionsToSend(none, 'r-honey', 6)).toBe(6);
});

test('the text fingerprint changes when the text does, and only then', () => {
  expect(textHash(cookidooRecipe(HONEY, 3))).toBe(textHash(cookidooRecipe(HONEY, 3)));
  expect(textHash(cookidooRecipe(HONEY, 3))).not.toBe(textHash(cookidooRecipe(HONEY, 4)));
  expect(textHash(cookidooRecipe(HONEY, 3))).not.toBe(textHash(cookidooRecipe({ ...HONEY, title: 'Other' }, 3)));
});

test('a recipe already in Cookidoo at these portions is reused as it is', () => {
  const r = { cookidoo_own_url: null, cookidoo_copies: { 4: { url: 'https://cookidoo.co.uk/c4', hash: 'abc' } } };
  expect(copyToUse(r, 4, 'abc')).toEqual({ why: null, url: 'https://cookidoo.co.uk/c4' });
});

test('a recipe whose steps or ingredients changed has that copy edited, in place', () => {
  const r = { cookidoo_own_url: null, cookidoo_copies: { 4: { url: 'https://cookidoo.co.uk/c4', hash: 'abc' } } };
  expect(copyToUse(r, 4, 'xyz')).toEqual({ why: 'changed', url: 'https://cookidoo.co.uk/c4' });
});

test('new portions get a copy of their own, and the copy for other portions is left alone', () => {
  const r = { cookidoo_own_url: null, cookidoo_copies: { 4: { url: 'https://cookidoo.co.uk/c4', hash: 'abc' } } };
  expect(copyToUse(r, 6, 'def')).toEqual({ why: 'new', url: null });
  expect(copyToUse({ cookidoo_own_url: null, cookidoo_copies: {} }, 4, 'abc')).toEqual({ why: 'new', url: null });
  expect(copyToUse({ cookidoo_own_url: null, cookidoo_copies: null }, 4, 'abc')).toEqual({ why: 'new', url: null });
});

test("an imported recipe's original is used and never copied or edited", () => {
  expect(copyToUse({ cookidoo_own_url: 'https://cookidoo.co.uk/own', cookidoo_copies: {} }, 4, 'abc')).toEqual({ why: null, url: 'https://cookidoo.co.uk/own' });
});

test('the first copy keeps the plain title; copies at other portions say their portions', () => {
  expect(copyTitle('Chicken casserole', 4, null)).toBe('Chicken casserole');
  expect(copyTitle('Chicken casserole', 4, 4)).toBe('Chicken casserole');
  expect(copyTitle('Chicken casserole', 6, 4)).toBe('Chicken casserole (6 portions)');
});

test('my week: the same dinner at new portions swaps to the copy for those portions', () => {
  expect(myWeekChanges([{ date: 'd1', recipeId: 'A', portions: 6 }], [{ date: 'd1', recipeId: 'A', portions: 4 }]))
    .toEqual({ add: [{ date: 'd1', recipeId: 'A', portions: 6 }], remove: [{ date: 'd1', recipeId: 'A', portions: 4 }] });
  expect(myWeekChanges([{ date: 'd1', recipeId: 'A', portions: 4 }], [{ date: 'd1', recipeId: 'A', portions: 4 }]))
    .toEqual({ add: [], remove: [] });
});

test('my week: an entry from before portions were recorded is left alone', () => {
  expect(myWeekChanges([{ date: 'd1', recipeId: 'A', portions: 4 }], [{ date: 'd1', recipeId: 'A', portions: null }]))
    .toEqual({ add: [], remove: [] });
});

test('a sync that saw a change while it ran finishes by asking again', () => {
  expect(finishStatus({ requested_at: '2026-10-16T19:05:00Z', started_at: '2026-10-16T19:00:00Z' }, 'done')).toBe('requested');
  expect(finishStatus({ requested_at: '2026-10-16T18:55:00Z', started_at: '2026-10-16T19:00:00Z' }, 'done')).toBe('done');
  expect(finishStatus({ requested_at: '2026-10-16T18:55:00Z', started_at: '2026-10-16T19:00:00Z' }, 'failed')).toBe('failed');
});

describe('which ingredients a TM7 step uses', () => {
  const recipe = (body: string, names: string[]) => ({
    ...HONEY,
    ingredients: names.map((name, i) => ({ position: i + 1, group_name: null, name, qty: 1, unit: '', note: null, qty_approx: false })),
    steps: [{ ...HONEY.steps[1], body }],
  });
  const used = (body: string, names: string[]) => cookidooRecipe(recipe(body, names), 6).ingredients.map((l) => l.replace(/^\S+ /, ''));

  test('an exact name wins over longer ones', () => {
    expect(used('Add the **soy sauce**.', ['soy sauce', 'low-sodium soy sauce'])).toEqual(['soy sauce']);
    expect(used('Add the **rice**.', ['basmati rice', 'rice vinegar'])).toEqual(['basmati rice']);
    expect(used('Add the **olives**.', ['pitted black olives', 'olive oil'])).toEqual(['pitted black olives']);
  });
  test('zest and juice point at the fruit, and plurals match', () => {
    expect(used('Add the **lemon zest**.', ['lemon', 'orange'])).toEqual(['lemon']);
    expect(used('Add the **tomatoes**.', ['cherry tomato'])).toEqual(['cherry tomato']);
    expect(used('Add the **chillies**.', ['red chilli'])).toEqual(['red chilli']);
  });
});

describe('settings chips', () => {
  test('time, temperature and speed become a settings chip the TM7 can guide', () => {
    expect(settingsHtml('5 min · 120°C · speed 1')).toBe('<cr-tts time="300" time-unit="s" temperature="120" temperature-unit="C" speed="1">5 min/120°C/speed 1</cr-tts>');
    expect(settingsHtml('4 min 30 sec · 120°C · ↺ speed 0.5')).toBe('<cr-tts time="270" time-unit="s" temperature="120" temperature-unit="C" speed="0.5" direction="CCW">4 min 30 sec/120°C/↺/speed 0.5</cr-tts>');
    expect(settingsHtml('3 sec · speed 7')).toBe('<cr-tts time="3" time-unit="s" speed="7">3 sec/speed 7</cr-tts>');
  });
  test('Varoma is the steaming mode, as Cookidoo stores it', () => {
    expect(settingsHtml('22 min · Varoma · speed 2')).toBe('<cr-mode time="1320" time-unit="s" speed="2" direction="CW" name="steaming" accessory="Varoma">22 min/Varoma/speed 2</cr-mode>');
    expect(settingsHtml('10 min · Varoma · ↺ speed 2')).toContain('direction="CCW"');
  });
  test('several settings in a row each get a chip, and anything without one stays as words', () => {
    expect(settingsHtml('3 sec · speed 7 → 4 sec · speed 5')).toBe('<cr-tts time="3" time-unit="s" speed="7">3 sec/speed 7</cr-tts>, then <cr-tts time="4" time-unit="s" speed="5">4 sec/speed 5</cr-tts>');
    expect(settingsHtml('4 min · dough mode')).toBe('4 min/dough mode');
    expect(settingsHtml('8 min · Varoma · speed 1 · MC off')).toBe('<cr-mode time="480" time-unit="s" speed="1" direction="CW" name="steaming" accessory="Varoma">8 min/Varoma/speed 1</cr-mode> MC off');
    expect(settingsHtml('2 min · 100°C · ↺ spoon speed')).toBe('<cr-tts time="120" time-unit="s" temperature="100" temperature-unit="C" speed="soft" direction="CCW">2 min/100°C/↺/spoon speed</cr-tts>');
    expect(settingsHtml('45 sec · ↺ soft')).toContain('speed="soft"');
  });
  test("each step's text keeps its words, escaped, with the chips after", () => {
    const c = cookidooRecipe({ ...HONEY, steps: [{ ...HONEY.steps[1], body: 'Rinse the **rice** & start <now>.', settings: '20 min · 100°C · speed 4' }] }, 3);
    expect(c.stepsHtml).toEqual(['Rinse the rice &amp; start &lt;now&gt;. <cr-tts time="1200" time-unit="s" temperature="100" temperature-unit="C" speed="4">20 min/100°C/speed 4</cr-tts>']);
  });
});

test('cookidooLinks: a Cookidoo recipe opens its own page', () => {
  expect(cookidooLinks({ cookidoo_own_url: 'https://cookidoo.co.uk/recipes/recipe/en-GB/r1', cookidoo_copies: {}, cookidoo_url: null }))
    .toEqual([{ url: 'https://cookidoo.co.uk/recipes/recipe/en-GB/r1', portions: null }]);
});

test('cookidooLinks: one link per Created Recipe size, smallest first; the old single link only when there are none', () => {
  const copies = { '6': { url: 'https://cookidoo.co.uk/c/6', hash: 'a' }, '4': { url: 'https://cookidoo.co.uk/c/4', hash: 'b' } };
  expect(cookidooLinks({ cookidoo_own_url: null, cookidoo_copies: copies, cookidoo_url: 'https://cookidoo.co.uk/c/4' }))
    .toEqual([{ url: 'https://cookidoo.co.uk/c/4', portions: 4 }, { url: 'https://cookidoo.co.uk/c/6', portions: 6 }]);
  expect(cookidooLinks({ cookidoo_own_url: null, cookidoo_copies: { '3': { url: 'https://cookidoo.co.uk/c/3', hash: 'a' } }, cookidoo_url: 'https://cookidoo.co.uk/c/3' }))
    .toEqual([{ url: 'https://cookidoo.co.uk/c/3', portions: 3 }]);
  expect(cookidooLinks({ cookidoo_own_url: null, cookidoo_copies: null, cookidoo_url: 'https://cookidoo.co.uk/c/x' })).toEqual([{ url: 'https://cookidoo.co.uk/c/x', portions: null }]);
  expect(cookidooLinks({ cookidoo_own_url: null, cookidoo_copies: {}, cookidoo_url: null })).toEqual([]);
});

test('cookidooLinks: only Cookidoo web addresses', () => {
  expect(cookidooLinks({ cookidoo_own_url: 'javascript:alert(1)', cookidoo_copies: { '4': { url: 'http://evil.example/x', hash: 'a' } }, cookidoo_url: null })).toEqual([]);
});

describe('send one recipe to Cookidoo', () => {
  const none = { cookidoo_own_url: null, cookidoo_copies: {}, cookidoo_portions: null, cookidoo_status: 'none' as const };
  test('a recipe with TM7 steps can be sent at the portions shown, rounded up to whole servings', () => {
    expect(sendButton({ ...HONEY, ...none }, 3.5)).toEqual({ label: 'Send to Cookidoo', portions: 4 });
  });
  test('no button for a recipe with no TM7 steps, or one imported from Cookidoo', () => {
    expect(sendButton({ ...HONEY, ...none, steps: HONEY.steps.map((s) => ({ ...s, machine: 'hob' as const })) }, 4)).toBeNull();
    expect(sendButton({ ...HONEY, ...none, cookidoo_own_url: 'https://cookidoo.co.uk/recipes/recipe/en-GB/r1' }, 4)).toBeNull();
  });
  test('already in Cookidoo at these portions: no button (its link is there); edited since: Update', () => {
    const sent = { ...HONEY, ...none, cookidoo_copies: { 4: { url: 'https://cookidoo.co.uk/created-recipes/en-GB/a', hash: textHash(copyText({ ...HONEY, ...none }, 4)) } }, cookidoo_status: 'sent' as const };
    expect(sendButton(sent, 4)).toBeNull();
    expect(sendButton(sent, 6)).toEqual({ label: 'Send to Cookidoo', portions: 6 });
    expect(sendButton({ ...sent, cookidoo_status: 'outdated' }, 4)).toEqual({ label: 'Update in Cookidoo', portions: 4 });
  });
  test("what Claude makes: a new copy, an edit of that size's copy, or nothing when it's already there unchanged", () => {
    const r = { ...HONEY, ...none };
    const fresh = sendPlan(r, 4);
    expect(fresh).toMatchObject({ why: 'new', url: null, portions: 4, text: { title: HONEY.title, portions: 4 } });
    const made = { ...r, cookidoo_portions: 4, cookidoo_copies: { 4: { url: 'https://cookidoo.co.uk/created-recipes/en-GB/a', hash: textHash(copyText({ ...r, cookidoo_portions: 4 }, 4)) } } };
    expect(sendPlan(made, 4)).toMatchObject({ why: null, url: 'https://cookidoo.co.uk/created-recipes/en-GB/a' });
    expect(sendPlan({ ...made, title: 'Renamed' }, 4)).toMatchObject({ why: 'changed', url: 'https://cookidoo.co.uk/created-recipes/en-GB/a' });
    expect(sendPlan(made, 6)).toMatchObject({ why: 'new', text: { title: `${HONEY.title} (6 portions)` } });
  });
  test('the main photo goes with the copy; a copy sent before it had one, or before it changed, needs updating', () => {
    const r = { ...HONEY, ...none, hero_image_path: 'h1/honey.jpg' };
    expect(sendPlan(r, 4)).toMatchObject({ why: 'new', text: { photo: 'h1/honey.jpg' } });
    expect(copyText({ ...HONEY, hero_image_path: null }, 4)).not.toHaveProperty('photo');
    const noPhoto = textHash(copyText({ ...r, hero_image_path: null, cookidoo_portions: 4 }, 4));
    const sent = { ...r, cookidoo_portions: 4, cookidoo_status: 'sent' as const, cookidoo_copies: { 4: { url: 'https://cookidoo.co.uk/created-recipes/en-GB/a', hash: noPhoto } } };
    expect(sendPlan(sent, 4)).toMatchObject({ why: 'changed' });
    expect(sendButton(sent, 4)).toEqual({ label: 'Update in Cookidoo', portions: 4 });
    const withPhoto = { ...sent, cookidoo_copies: { 4: { url: 'https://cookidoo.co.uk/created-recipes/en-GB/a', hash: textHash(copyText(sent, 4)) } } };
    expect(sendButton(withPhoto, 4)).toBeNull();
    expect(sendButton({ ...withPhoto, hero_image_path: 'h1/honey-2.jpg' }, 4)).toEqual({ label: 'Update in Cookidoo', portions: 4 });
  });
  test('a recipe Cookidoo shouldn\'t have is refused with a reason', () => {
    expect(sendPlan({ ...HONEY, ...none, steps: [] }, 4)).toEqual({ refused: 'This recipe has no Thermomix steps, so there is nothing for Cookidoo.' });
    expect(sendPlan({ ...HONEY, ...none, cookidoo_own_url: 'https://cookidoo.co.uk/recipes/recipe/en-GB/r1' }, 4)).toEqual({ refused: 'This recipe came from your Cookidoo, so it is there already.' });
  });
});
