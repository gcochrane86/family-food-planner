import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { fakeRepo, PARTNER, TODDLER, YOU, type FakeRepo } from '../../test/fakeRepo';
import { BEEF, CHOW, COD, CURRY, DONER, HONEY, NEXT_WEEK, PENNE, SALMON, TACOS } from '../../test/fixtures';
import type { BasketRun, MealSlot, WeekPlanRequest, WeekSnack } from '../../lib/types';
import WeekView from './WeekView';

const h = vi.hoisted(() => ({ repo: null as unknown as FakeRepo }));
vi.mock('../../lib/repo', () => ({ get repo() { return h.repo; } }));
vi.mock('../../auth/AuthProvider', () => ({ useAuth: () => ({ householdId: 'h1' }) }));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-10-16T19:30:00Z')); // Friday evening, after the proposal
  h.repo = fakeRepo();
  h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY]);
  h.repo.listMembers.mockResolvedValue([YOU, PARTNER, TODDLER]);
  h.repo.getSettings.mockResolvedValue({ weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1 });
});
afterEach(() => { vi.useRealTimers(); });

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const day = (label: RegExp) => screen.getByRole('dialog', { name: label });
const tile = async (name: string) => screen.findByRole('button', { name: new RegExp(`^${name}`) });

/** A meal's photo card on an open day (a link to its recipe, or a button). */
const mealCard = (d: HTMLElement, meal: string) =>
  [...within(d).queryAllByRole('link'), ...within(d).queryAllByRole('button')].find((el) => el.getAttribute('aria-label')?.startsWith(`${meal}:`))!;

/** Opens a meal's options on an open day, as holding its photo does, and returns them. */
function opts(label: RegExp, meal: 'Breakfast' | 'Lunch' | 'Dinner') {
  const d = day(label);
  const open = within(d).queryByRole('dialog', { name: `${meal} options` });
  if (open) return open;
  fireEvent.contextMenu(mealCard(d, meal));
  return within(d).getByRole('dialog', { name: `${meal} options` });
}

/** Approves the draft as the Week tab does: Approve week, then the snacks step's Approve week. */
async function approveWeek(find = false) {
  await user().click(find ? await screen.findByRole('button', { name: 'Approve week' }) : screen.getByRole('button', { name: 'Approve week' }));
  const snacks = await screen.findByRole('dialog', { name: "This week's snacks" });
  await user().click(within(snacks).getByRole('button', { name: 'Approve week' }));
}

/** Opens a day's sheet from its tile, closing any day that's already open. */
async function openDay(name: string) {
  for (let i = 0; i < 3 && screen.queryAllByRole('dialog').length; i++) await user().keyboard('{Escape}');
  await user().click(await tile(name));
}

test('a draft week shows the review banner and can be approved', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  expect(await screen.findByText("Next week's menu is ready")).toBeInTheDocument();
  await approveWeek();
  expect(h.repo.approveWeek).toHaveBeenCalledWith('w-next');
  await user().click(await screen.findByRole('button', { name: 'Not now' }));
  expect(await screen.findByText('✓ Approved')).toBeInTheDocument();
});

describe('approving opens your shopping', () => {
  const approve = async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await approveWeek(true);
    return screen.findByRole('dialog', { name: 'Your shopping' });
  };

  test("the sheet shows the Sainsbury's list (the top-up list stays on the Shop tab), and Not now closes it", async () => {
    const sheet = await approve();
    expect(await within(sheet).findByRole('region', { name: "Sainsbury's" })).toBeInTheDocument();
    expect(within(sheet).queryByRole('region', { name: /Tuesday|Top-up/ })).not.toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: "Ready for Sainsbury's" })).not.toBeInTheDocument();
    await user().click(within(sheet).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog', { name: 'Your shopping' })).not.toBeInTheDocument();
    expect(h.repo.requestRun).not.toHaveBeenCalled();
  });

  test("Send to Sainsbury's asks for the one Sainsbury's delivery", async () => {
    const sheet = await approve();
    await user().click(await within(sheet).findByRole('button', { name: "Send to Sainsbury's" }));
    expect(h.repo.requestRun).toHaveBeenCalledWith('w-next', 'sun', true);
    expect(h.repo.requestRun).not.toHaveBeenCalledWith('w-next', 'tue', true);
    expect(await within(sheet).findByText(/Claude starts filling your trolley in a few seconds/)).toBeInTheDocument();
    await user().click(within(sheet).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog', { name: 'Your shopping' })).not.toBeInTheDocument();
  });

  test('a dinner from the freezer has to be checked before sending', async () => {
    const week = await h.repo.getWeek('h1', '2026-10-19');
    const slots = week.slots.map((sl: MealSlot) => (sl.slot === 'dinner' && sl.date === '2026-10-20' ? { ...sl, batch: 'frozen' as const } : sl));
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? { ...week, slots } : { week: null, slots: [] }));
    const sheet = await approve();
    expect(await within(sheet).findByRole('region', { name: 'Check the freezer first' })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: "Send to Sainsbury's" })).toBeDisabled();
  });
});

describe('Monday prep tile', () => {
  test("before the week, the first tile is Monday's prep, done the Sunday before", async () => {
    render(<WeekView />, { wrapper: MemoryRouter }); // Friday 16 Oct; the week starts Monday 19
    const t = await screen.findByRole('link', { name: 'Monday prep, Sunday 18 Oct' });
    expect(t).toHaveAttribute('href', '/today?day=2026-10-18');
    expect(t.compareDocumentPosition(await tile('Mon')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("on the Sunday itself it opens today's cooking", async () => {
    vi.setSystemTime(new Date('2026-10-18T15:00:00Z'));
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await screen.findByRole('link', { name: 'Monday prep, tonight' })).toHaveAttribute('href', '/today');
  });

  test('once the week has started, no Monday prep tile', async () => {
    vi.setSystemTime(new Date('2026-10-19T15:00:00Z'));
    render(<WeekView />, { wrapper: MemoryRouter });
    await screen.findByRole('link', { name: /Today's cooking/ });
    expect(screen.queryByRole('link', { name: /Monday prep/ })).not.toBeInTheDocument();
  });
});

describe('new recipes to check', () => {
  test("a draft week lists the recipes Claude made up for it, and marks their days", async () => {
    h.repo.listRecipes.mockResolvedValue([{ ...HONEY, source: 'claude', planned_for: '2026-10-19' }, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY]);
    render(<WeekView />, { wrapper: MemoryRouter });
    const box = await screen.findByRole('region', { name: 'New recipes to check' });
    expect(within(box).getByText(/Claude made these up for this week/i)).toBeInTheDocument();
    const link = within(box).getByRole('link', { name: /Almond-Crusted Honey Chilli Chicken/ });
    expect(link).toHaveAttribute('href', '/recipes/r-honey');
    expect(within(box).getByText(/Monday/)).toBeInTheDocument();
    expect(within(await tile('Mon')).getByText('New')).toBeInTheDocument();
    expect(within(await tile('Tue')).queryByText('New')).not.toBeInTheDocument();
  });

  test("recipes from your library, or made up for another week, aren't flagged; nor is an approved week", async () => {
    h.repo.listRecipes.mockResolvedValue([{ ...HONEY, source: 'claude', planned_for: '2026-10-12' }, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY]);
    render(<WeekView />, { wrapper: MemoryRouter });
    await screen.findByText("Next week's menu is ready");
    expect(screen.queryByRole('region', { name: 'New recipes to check' })).not.toBeInTheDocument();
    cleanup();
    h.repo.listRecipes.mockResolvedValue([{ ...HONEY, source: 'claude', planned_for: '2026-10-19' }, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY]);
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === NEXT_WEEK.week.week_start
      ? { ...JSON.parse(JSON.stringify(NEXT_WEEK)), week: { ...NEXT_WEEK.week, status: 'approved' } } : { week: null, slots: [] }));
    render(<WeekView />, { wrapper: MemoryRouter });
    await screen.findByText('✓ Approved');
    expect(screen.queryByRole('region', { name: 'New recipes to check' })).not.toBeInTheDocument();
    expect(within(await tile('Mon')).queryByText('New')).not.toBeInTheDocument();
  });
});

describe('swipe to swap', () => {
  async function openSwap() {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Tue');
    await user().click(within(opts(/Tuesday/, 'Dinner')).getByRole('button', { name: 'Swap' }));
    return screen.getByRole('dialog', { name: "Swap Tuesday's dinner" });
  }
  const top = (stack: HTMLElement) => within(stack).getAllByRole('group', { name: /^Suggestion/ }).at(-1)!;

  test('✓ chooses the top card and saves it as locked', async () => {
    const stack = await openSwap();
    expect(within(stack).getByText(/^1 of \d/)).toBeInTheDocument();
    const title = within(top(stack)).getByRole('heading').textContent;
    await user().click(within(stack).getByRole('button', { name: 'Choose' }));
    const dinner = h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-20' && s.slot === 'dinner')!;
    expect(dinner.locked).toBe(true);
    expect(dinner.recipe_id).not.toBe('r-salmon');
    expect(screen.queryByRole('dialog', { name: /Swap/ })).not.toBeInTheDocument();
    expect(within(day(/Tuesday/)).getAllByText(title!).length).toBeGreaterThan(0);
  });

  test('✕ skips to the next card', async () => {
    const stack = await openSwap();
    const first = within(top(stack)).getByRole('heading').textContent;
    await user().click(within(stack).getByRole('button', { name: 'Skip' }));
    expect(within(stack).getByText(/^2 of \d/)).toBeInTheDocument();
    expect(within(top(stack)).getByRole('heading').textContent).not.toBe(first);
    expect(h.repo.saveSlots).not.toHaveBeenCalled();
  });

  test('a sideways swipe right chooses; a mostly-vertical drag does nothing', async () => {
    const stack = await openSwap();
    fireEvent.touchStart(top(stack), { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchEnd(top(stack), { changedTouches: [{ clientX: 140, clientY: 400 }] });
    await act(async () => { vi.advanceTimersByTime(50); });
    expect(h.repo.saveSlots).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: /Swap/ })).toBeInTheDocument();
    fireEvent.touchStart(top(stack), { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchEnd(top(stack), { changedTouches: [{ clientX: 280, clientY: 110 }] });
    await vi.waitFor(() => expect(h.repo.saveSlots).toHaveBeenCalled());
  });

  test('after the last card, browse all recipes and pick one', async () => {
    const stack = await openSwap();
    while (within(stack).queryByRole('button', { name: 'Skip' })) await user().click(within(stack).getByRole('button', { name: 'Skip' }));
    await user().click(within(stack).getByRole('button', { name: 'Browse all recipes' }));
    await user().type(within(stack).getByRole('searchbox', { name: 'Search recipes' }), 'tacos');
    await user().click(within(stack).getByRole('button', { name: TACOS.title }));
    const dinner = h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-20' && s.slot === 'dinner')!;
    expect(dinner.recipe_id).toBe('r-tacos');
  });

  test('search is there from the start: pick exactly the recipe you want, or go back to the suggestions', async () => {
    const stack = await openSwap();
    await user().click(within(stack).getByRole('button', { name: 'Search recipes' }));
    expect(within(stack).getByRole('searchbox', { name: 'Search recipes' })).toHaveFocus();
    await user().click(within(stack).getByRole('button', { name: 'Suggestions' }));
    expect(within(stack).getByRole('button', { name: 'Skip' })).toBeInTheDocument();
    await user().click(within(stack).getByRole('button', { name: 'Search recipes' }));
    await user().type(within(stack).getByRole('searchbox', { name: 'Search recipes' }), 'tacos');
    await user().click(within(stack).getByRole('button', { name: TACOS.title }));
    const dinner = h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-20' && s.slot === 'dinner')!;
    expect(dinner.recipe_id).toBe('r-tacos');
  });

  test('Escape closes the stack', async () => {
    await openSwap();
    await user().keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: /Swap/ })).not.toBeInTheDocument();
  });
});

test('out tonight on the cook-once dinner sends the next lunch back to its routine', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Mon');
  await user().click(within(opts(/Monday/, 'Dinner')).getByRole('button', { name: 'Out tonight' }));
  expect(within(opts(/Monday/, 'Dinner')).getByRole('button', { name: 'Plan a dinner' })).toBeInTheDocument();
  await openDay('Tue');
  expect(within(opts(/Tuesday/, 'Lunch')).getByRole('button', { name: 'Sandwich' })).toHaveAttribute('aria-pressed', 'true');
  const saved = h.repo.saveSlots.mock.calls.at(-1)![0];
  expect(saved.find((s) => s.date === '2026-10-20' && s.slot === 'lunch')!.mode).toBe('routine');
});

test('out for lunch: from the lunch options, shown on the day and its tile, and a lunch can be picked again', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Tue');
  await user().click(within(opts(/Tuesday/, 'Lunch')).getByRole('button', { name: 'Out for lunch' }));
  const saved = h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-20' && s.slot === 'lunch')!;
  expect(saved).toMatchObject({ mode: 'out', recipe_id: null, source_date: null, routine_choice: null, reason: 'Out for lunch' });
  expect(within(day(/Tuesday/)).getByRole('button', { name: /^Lunch: Out for lunch/ })).toBeInTheDocument();
  await user().click(within(opts(/Tuesday/, 'Lunch')).getByRole('button', { name: 'Sandwich' }));
  const back = h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-20' && s.slot === 'lunch')!;
  expect(back).toMatchObject({ mode: 'routine', routine_choice: 'Chicken sandwich' });
  await user().click(within(opts(/Tuesday/, 'Lunch')).getByRole('button', { name: 'Out for lunch' }));
  await user().keyboard('{Escape}');
  expect(within(await tile('Tuesday 20')).getByText('Out for lunch')).toBeInTheDocument();
});

test('guests +2 shows the new portions', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Fri');
  await user().click(within(opts(/Friday/, 'Dinner')).getByRole('button', { name: 'Add a guest' }));
  await user().click(within(opts(/Friday/, 'Dinner')).getByRole('button', { name: 'Add a guest' }));
  expect(within(day(/Friday/)).getByText(/5.5 portions · 2 guests/)).toBeInTheDocument();
});

test('shows a tile per day with breakfast, lunch and dinner', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  const names = ['Monday 19', 'Tuesday 20', 'Wednesday 21', 'Thursday 22', 'Friday 23', 'Saturday 24', 'Sunday 25'];
  for (const n of names) expect(await tile(n)).toBeInTheDocument();
  const mon = await tile('Monday 19');
  expect(within(mon).getByText(HONEY.title)).toBeInTheDocument();
  expect(within(mon).getByText('Packed lunch')).toBeInTheDocument();
  for (const tag of ['Office', 'Prep tonight', 'Cook once ×2']) expect(within(mon).queryByText(tag)).not.toBeInTheDocument();
});

test('the week tile shows no balance chips', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await screen.findByRole('button', { name: 'Approve week' });
  expect(screen.queryByText('2 chicken')).not.toBeInTheDocument();
});

test('tapping a day opens it with its options, and changes show on its tile', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Monday');
  const mon = day(/Monday 19 October/);
  const more = within(opts(/Monday 19 October/, 'Dinner')).getByRole('region', { name: 'More options' });
  for (const name of ['Swap', 'Out tonight', 'Add a guest', 'More portions']) expect(within(more).getByRole('button', { name })).toBeInTheDocument();
  expect(within(mon).queryByRole('button', { name: /Mark cooked|Keep/ })).not.toBeInTheDocument();
  expect(within(mon).queryByText(/Prep tonight/)).not.toBeInTheDocument();
  await user().click(within(mon).getByRole('button', { name: 'Out tonight' }));
  await user().keyboard('{Escape}');
  expect(within(await tile('Monday 19')).getByText('Out tonight', { selector: 'span.dinner' })).toBeInTheDocument();
});

test('portions can be changed in the day', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Tue');
  await user().click(within(opts(/Tuesday/, 'Dinner')).getByRole('button', { name: 'More portions' }));
  let saved = h.repo.saveSlots.mock.calls.at(-1)![0];
  expect(saved[0]).toMatchObject({ date: '2026-10-20', slot: 'dinner', portions: 3.5 });
  for (let i = 0; i < 8; i++) await user().click(within(opts(/Tuesday/, 'Dinner')).getByRole('button', { name: 'Fewer portions' }));
  saved = h.repo.saveSlots.mock.calls.at(-1)![0];
  expect(saved[0].portions).toBe(0.5);
  expect(within(opts(/Tuesday/, 'Dinner')).getByRole('button', { name: 'Fewer portions' })).toBeDisabled();
});

test('Escape closes the day and returns focus to its tile', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Wednesday');
  expect(day(/Wednesday/)).toBeInTheDocument();
  await user().keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(await tile('Wednesday 21')).toHaveFocus();
  await openDay('Wednesday');
  await user().click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('a 5-day plan shows 5 day tiles and the week tile', async () => {
  h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
    ? { week: { ...NEXT_WEEK.week, days: 5 }, slots: NEXT_WEEK.slots.filter((s) => s.date <= '2026-10-23') }
    : { week: null, slots: [] }));
  render(<WeekView />, { wrapper: MemoryRouter });
  expect(await tile('Friday 23')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Saturday/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Approve week' })).toBeInTheDocument();
});

test('breakfast shows the planned choice and records what you had', async () => {
  h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
    ? { ...NEXT_WEEK, slots: NEXT_WEEK.slots.map((s) => (s.slot === 'breakfast' && s.date === '2026-10-22' ? { ...s, reason: 'Baked oats' } : s)) }
    : { week: null, slots: [] }));
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Thu');
  for (const name of ['Overnight oats', 'Baked oats', 'Eggs & porridge']) expect(within(opts(/Thursday/, 'Breakfast')).getByRole('button', { name })).toBeInTheDocument();
  expect(within(opts(/Thursday/, 'Breakfast')).getByRole('button', { name: 'Baked oats' })).toHaveAttribute('aria-pressed', 'true');
  await user().click(within(opts(/Thursday/, 'Breakfast')).getByRole('button', { name: 'Eggs & porridge' }));
  expect(within(opts(/Thursday/, 'Breakfast')).getByRole('button', { name: 'Eggs & porridge' })).toHaveAttribute('aria-pressed', 'true');
  expect(within(opts(/Thursday/, 'Breakfast')).getByRole('button', { name: 'Baked oats' })).toHaveAttribute('aria-pressed', 'false');
  const saved = h.repo.saveSlots.mock.calls.at(-1)![0];
  expect(saved[0]).toMatchObject({ slot: 'breakfast', routine_choice: 'Eggs & porridge' });
});

test('with no plan yet it says when the menu arrives and can make a quick one now', async () => {
  h.repo.getWeek.mockResolvedValue({ week: null, slots: [] });
  render(<WeekView />, { wrapper: MemoryRouter });
  expect(await screen.findByText('The app proposes next week on Friday evening')).toBeInTheDocument();
  await user().click(screen.getByRole('button', { name: 'Quick menu' }));
  expect(h.repo.proposeNow).toHaveBeenCalledWith('2026-10-19');
});

describe('Plan with Claude', () => {
  const request = (over: Partial<WeekPlanRequest> = {}): WeekPlanRequest => ({
    id: 'q1', household_id: 'h1', week_start: '2026-10-19', note: null, status: 'requested', requested_at: '2026-10-16T19:00:00Z', summary: null, ...over,
  });

  const planLink = () => screen.findByRole('link', { name: 'Plan with Claude' });

  test('Plan with Claude opens the choices for the week', async () => {
    h.repo.getWeek.mockResolvedValue({ week: null, slots: [] });
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await planLink()).toHaveAttribute('href', '/plan?week=2026-10-19');
    expect(screen.queryByRole('textbox', { name: 'Anything for this week?' })).not.toBeInTheDocument();
  });

  test('while Claude is planning, Quick menu still works and the request can be cancelled', async () => {
    h.repo.getWeek.mockResolvedValue({ week: null, slots: [] });
    h.repo.getWeekPlanRequest.mockResolvedValue(request({ status: 'planning', requested_at: new Date().toISOString() }));
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await screen.findByText(/Waiting for Claude to save the plan for next week/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Plan with Claude' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quick menu' })).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Cancel' }));
    expect(h.repo.cancelWeekPlan).toHaveBeenCalledWith('q1');
    expect(await planLink()).toBeInTheDocument();
  });

  test("an old request that never finished doesn't hide Plan with Claude, and Friday's wording is about the app's own menu", async () => {
    h.repo.getWeek.mockResolvedValue({ week: null, slots: [] });
    h.repo.getWeekPlanRequest.mockResolvedValue(request({ status: 'planning', requested_at: new Date(Date.now() - 30 * 60_000).toISOString() }));
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await planLink()).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for Claude/)).not.toBeInTheDocument();
    expect(screen.getByText(/The app proposes next week on Friday evening/)).toBeInTheDocument();
    expect(screen.queryByText(/Mac/)).not.toBeInTheDocument();
  });

  test('a failed request is not offered again under an approved week', async () => {
    const week = await h.repo.getWeek('h1', '2026-10-19');
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19'
      ? { ...week, week: { ...week.week!, status: 'approved', proposed_at: '2026-10-16T18:00:00Z' } } : { week: null, slots: [] }));
    h.repo.getWeekPlanRequest.mockResolvedValue(request({ status: 'failed', summary: 'That week was approved while planning.' }));
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await screen.findByText('✓ Approved')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Try again' })).not.toBeInTheDocument();
  });

  test('a failed request says why, and Try again opens the choices again', async () => {
    h.repo.getWeek.mockResolvedValue({ week: null, slots: [] });
    h.repo.getWeekPlanRequest.mockResolvedValue(request({ status: 'failed', note: 'Out Wednesday', summary: 'Stopped part-way.' }));
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await screen.findByText(/Stopped part-way/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Try again' })).toHaveAttribute('href', '/plan?week=2026-10-19');
  });

  test('replanning a draft opens the choices to replace it', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await screen.findByRole('link', { name: 'Replan with Claude' })).toHaveAttribute('href', '/plan?week=2026-10-19&replace=1');
    expect(h.repo.requestWeekPlan).not.toHaveBeenCalled();
  });

  test("a week Claude planned shows Claude's summary", async () => {
    const week = await h.repo.getWeek('h1', '2026-10-19');
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19'
      ? { ...week, week: { ...week.week!, planned_by: 'claude', summary: 'Fish on Thursday from the fishmonger; the ginger gets used twice.' } }
      : { week: null, slots: [] }));
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await screen.findByText('Planned by Claude')).toBeInTheDocument();
    expect(screen.getByText(/the ginger gets used twice/)).toBeInTheDocument();
  });
});

test('on Saturday an unapproved week reminds you of the deadline', async () => {
  vi.setSystemTime(new Date('2026-10-17T10:00:00Z'));
  render(<WeekView />, { wrapper: MemoryRouter });
  expect(await screen.findByText(/Approve by 2pm today for Sunday's delivery/)).toBeInTheDocument();
});

test('a failed save only undoes its own change, and later changes still save', async () => {
  h.repo.saveSlots
    .mockImplementationOnce(() => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('offline')), 50)))
    .mockImplementation(async () => {});
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Mon');
  await user().click(within(opts(/Monday/, 'Dinner')).getByRole('button', { name: 'Add a guest' }));
  await openDay('Tue');
  await user().click(within(opts(/Tuesday/, 'Dinner')).getByRole('button', { name: 'Out tonight' }));
  await act(async () => { vi.advanceTimersByTime(200); });
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save that change");
  expect(within(opts(/Tuesday/, 'Dinner')).getByRole('button', { name: 'Plan a dinner' })).toBeInTheDocument();
  await openDay('Mon');
  expect(within(day(/Monday/)).getByText(/^3(\.0)? portions/)).toBeInTheDocument();
  const last = h.repo.saveSlots.mock.calls.at(-1)![0];
  expect(last.find((s) => s.date === '2026-10-20' && s.slot === 'dinner')!.mode).toBe('out');
});

test('two very quick taps both count and save in order', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Fri');
  const add = within(opts(/Friday/, 'Dinner')).getByRole('button', { name: 'Add a guest' });
  act(() => { fireEvent.click(add); fireEvent.click(add); });
  expect(within(day(/Friday/)).getByText(/2 guests/)).toBeInTheDocument();
  await act(async () => { vi.advanceTimersByTime(50); });
  const guestsSaved = h.repo.saveSlots.mock.calls.map((c) => c[0].find((s) => s.slot === 'dinner')!.guests);
  expect(guestsSaved).toEqual([1, 2]);
});

test('the day sheet sits above the bottom nav', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Mon');
  const overlay = day(/Monday/).parentElement!;
  expect(overlay.parentElement).toBe(document.body);
  expect(overlay.className).toContain('z-30');
});

describe('Cookidoo on the week tile', () => {
  const approved = { ...NEXT_WEEK, week: { ...NEXT_WEEK.week, status: 'approved' as const, approved_at: '2026-10-16T19:00:00Z' } };
  const run = (status: 'requested' | 'filling' | 'done' | 'failed', summary: string | null = null) =>
    ({ id: 'c1', plan_week_id: 'w-next', status, requested_at: '2026-10-16T19:00:00Z', started_at: null, finished_at: null, summary });
  const cases: [Parameters<typeof run>, RegExp][] = [
    [['requested'], /Cookidoo: waiting for Claude/],
    [['filling'], /Cookidoo: sending…/],
    [['done'], /✓ In Cookidoo/],
    [['failed', 'Cookidoo was signed out'], /Cookidoo didn't sync: Cookidoo was signed out/],
  ];
  for (const [args, text] of cases) {
    test(`shows ${args[0]}`, async () => {
      h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19' ? approved : { week: null, slots: [] }));
      h.repo.getCookidooRun.mockResolvedValue(run(...args));
      render(<WeekView />, { wrapper: MemoryRouter });
      expect(await screen.findByText(text)).toBeInTheDocument();
    });
  }
  test("a sync that didn't finish can be tried again", async () => {
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19' ? approved : { week: null, slots: [] }));
    h.repo.getCookidooRun.mockResolvedValue(run('failed', 'Cookidoo was signed out'));
    render(<WeekView />, { wrapper: MemoryRouter });
    await user().click(await screen.findByRole('button', { name: 'Try again' }));
    expect(h.repo.requestCookidooSync).toHaveBeenCalledWith('w-next');
    expect(await screen.findByText(/Cookidoo: waiting for Claude/)).toBeInTheDocument();
  });

  test('a draft week shows nothing about Cookidoo, and approving says it is waiting', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await screen.findByRole('button', { name: 'Approve week' });
    expect(screen.queryByText(/Cookidoo/)).not.toBeInTheDocument();
    await approveWeek();
    expect(await screen.findByText(/Cookidoo: waiting for Claude/)).toBeInTheDocument();
  });
});

describe('one photo per meal', () => {
  test('dinner comes first, then lunch and breakfast, each one photo with no option rows showing', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Tue');
    const tue = day(/Tuesday/);
    const cards = [...within(tue).getAllByLabelText(/^(Dinner|Lunch|Breakfast):/)].map((b) => b.getAttribute('aria-label')!.split(':')[0]);
    expect(cards).toEqual(['Dinner', 'Lunch', 'Breakfast']);
    expect(within(tue).queryByRole('group', { name: 'Lunch options' })).not.toBeInTheDocument();
    expect(within(tue).queryByRole('button', { name: 'Swap' })).not.toBeInTheDocument();
    expect(within(mealCard(tue, 'Dinner'))).toBeTruthy();
    expect(within(mealCard(tue, 'Dinner')).getByText('Hold for options')).toBeInTheDocument();
    expect(within(mealCard(tue, 'Breakfast')).getByText('Hold for options')).toBeInTheDocument();
  });

  test('holding the dinner photo opens its options; tapping it opens the recipe', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Tue');
    const card = within(day(/Tuesday/)).getByRole('link', { name: /^Dinner:/ });
    expect(card).toHaveAttribute('href', '/recipes/r-salmon?day=2026-10-20&slot=dinner');
    fireEvent.pointerDown(card, { clientX: 10, clientY: 10 });
    await act(async () => { vi.advanceTimersByTime(600); });
    fireEvent.pointerUp(card);
    const opts = within(day(/Tuesday/)).getByRole('dialog', { name: 'Dinner options' });
    expect(within(opts).getByRole('button', { name: 'Swap' })).toBeInTheDocument();
    expect(within(opts).getByRole('button', { name: 'Out tonight' })).toBeInTheDocument();
    await user().click(within(opts).getByRole('button', { name: 'Done' }));
    expect(within(day(/Tuesday/)).queryByRole('dialog', { name: 'Dinner options' })).not.toBeInTheDocument();
  });

  test('holding breakfast (or right-clicking) opens its choices, and the photo follows the pick', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    fireEvent.contextMenu(mealCard(day(/Thursday/), 'Breakfast'));
    const opts = within(day(/Thursday/)).getByRole('dialog', { name: 'Breakfast options' });
    await user().click(within(opts).getByRole('button', { name: 'Eggs & porridge' }));
    await user().click(within(opts).getByRole('button', { name: 'Done' }));
    expect(mealCard(day(/Thursday/), 'Breakfast')).toHaveAttribute('aria-label', 'Breakfast: Eggs & porridge');
  });
});

describe('the day pop-up', () => {
  test('each meal shows its photo, or a placeholder while there is none', async () => {
    h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, { ...SALMON, hero_image_path: 'h1/hero/salmon.jpg' }, PENNE, CHOW, BEEF, COD, CURRY,
      { ...TACOS, id: 'r-bo', slug: 'baked-oats', title: 'Baked Oats', kind: 'component', hero_image_path: 'h1/hero/bo.jpg' }]);
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
      ? { ...NEXT_WEEK, slots: NEXT_WEEK.slots.map((s) => (s.slot === 'breakfast' && s.date === '2026-10-20' ? { ...s, reason: 'Baked oats' } : s)) }
      : { week: null, slots: [] }));
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Tue');
    const tue = day(/Tuesday/);
    expect(within(tue).getByRole('img', { name: 'Baked oats' })).toHaveAttribute('src', 'https://img.test/h1/hero/bo.jpg');
    expect(h.repo.heroUrl).toHaveBeenCalledWith('h1/hero/bo.jpg', 600);
    expect(within(tue).getByRole('img', { name: SALMON.title })).toHaveAttribute('src', 'https://img.test/h1/hero/salmon.jpg');
    expect(within(tue).getByText(/Photo of Leftover Almond-Crusted Honey Chilli Chicken/)).toBeInTheDocument();
  });

  test('lunch offers leftovers or a sandwich when last night reheats well, and remembers the pick', async () => {
    h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, SALMON, PENNE, CHOW, { ...BEEF, reheats_well: true }, COD, CURRY]);
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    const leftover = within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: /Leftover Soy & Ginger Beef/ });
    expect(leftover).toHaveAttribute('aria-pressed', 'true');
    await user().click(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Sandwich' }));
    expect(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: /Chicken sandwich/ })).toHaveAttribute('aria-pressed', 'true');
    const saved = h.repo.saveSlots.mock.calls.at(-1)![0];
    expect(saved[0]).toMatchObject({ date: '2026-10-22', slot: 'lunch', routine_choice: 'Chicken sandwich' });
  });

  test('a home lunch offers a Sandwich card and a Poke bowl card, chicken sandwich first, and saves the pick', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    expect(within(opts(/Thursday/, 'Lunch')).queryByRole('button', { name: /Leftover/ })).not.toBeInTheDocument();
    expect(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Sandwich' })).toHaveAttribute('aria-pressed', 'true');
    await user().click(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Sandwich' }));
    expect(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Chicken sandwich' })).toHaveAttribute('aria-pressed', 'true');
    await user().click(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Poke bowl' }));
    expect(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Poke bowl' })).toHaveAttribute('aria-pressed', 'true');
    expect(h.repo.saveSlots.mock.calls.at(-1)![0][0]).toMatchObject({ date: '2026-10-22', slot: 'lunch', routine_choice: 'Tuna poke bowl' });
    await user().keyboard('{Escape}');
    expect(within(await tile('Thursday 22')).getByText('Tuna poke bowl')).toBeInTheDocument();
  });

  test('an office day shows the packed lunch', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Mon');
    expect(within(day(/Monday/)).getByText('Burrito bowl (packed)')).toBeInTheDocument();
  });
});

describe("How was last night's dinner?", () => {
  // Friday 16 Oct, 10am: last night is Thursday 15th, in "this week", while the screen shows next week.
  const THIS_WEEK = {
    week: { ...NEXT_WEEK.week, id: 'w-this', week_start: '2026-10-12', status: 'approved' as const },
    slots: [{ ...NEXT_WEEK.slots.find((s) => s.slot === 'dinner' && s.date === '2026-10-19')!, id: 'thu-dinner', plan_week_id: 'w-this', date: '2026-10-15', portions: 3 }],
  };
  function weeks(thu: Partial<MealSlot> = {}) {
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-12'
      ? { ...THIS_WEEK, slots: THIS_WEEK.slots.map((s) => ({ ...s, ...thu })) }
      : start === '2026-10-19' ? JSON.parse(JSON.stringify(NEXT_WEEK)) : { week: null, slots: [] }));
  }
  beforeEach(() => { vi.setSystemTime(new Date('2026-10-16T09:00:00Z')); localStorage.clear(); });

  test("asks about last night's dinner even while next week is showing", async () => {
    weeks();
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await screen.findByText("How was last night's Almond-Crusted Honey Chilli Chicken?")).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Next week' })).toBeInTheDocument();
  });

  test('the answers save to that dinner, and 👍 makes step photos', async () => {
    weeks();
    render(<WeekView />, { wrapper: MemoryRouter });
    const card = await screen.findByRole('region', { name: /How was last night/ });
    await user().click(within(card).getByRole('button', { name: 'About right' }));
    await vi.waitFor(() => expect(h.repo.saveSlots).toHaveBeenCalled());
    const saved = h.repo.saveSlots.mock.calls.at(-1)![0][0];
    expect(saved).toMatchObject({ date: '2026-10-15', slot: 'dinner', plan_week_id: 'w-this', portions_verdict: 'right' });
    expect(saved.cooked_at).toBeTruthy();
    await user().click(within(card).getByRole('button', { name: '👍 Have it again' }));
    expect(h.repo.rateRecipe).toHaveBeenCalledWith('r-honey', 'up');
    await vi.waitFor(() => expect(h.repo.generateStepPhoto).toHaveBeenCalled());
    expect(await screen.findByText(/Thanks/)).toBeInTheDocument();
  });

  test('× hides it, and it stays hidden next time', async () => {
    weeks();
    const { unmount } = render(<WeekView />, { wrapper: MemoryRouter });
    const card = await screen.findByRole('region', { name: /How was last night/ });
    await user().click(within(card).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('region', { name: /How was last night/ })).not.toBeInTheDocument();
    unmount();
    render(<WeekView />, { wrapper: MemoryRouter });
    await screen.findByRole('heading', { name: 'Next week' });
    expect(screen.queryByRole('region', { name: /How was last night/ })).not.toBeInTheDocument();
  });

  test('not asked when already answered, or when you were out', async () => {
    h.repo.listRecipes.mockResolvedValue([{ ...HONEY, rating: 'up' }, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY]);
    weeks({ portions_verdict: 'right' });
    const { unmount } = render(<WeekView />, { wrapper: MemoryRouter });
    await screen.findByRole('heading', { name: 'Next week' });
    expect(screen.queryByRole('region', { name: /How was last night/ })).not.toBeInTheDocument();
    unmount();
    weeks({ mode: 'out' });
    render(<WeekView />, { wrapper: MemoryRouter });
    await screen.findByRole('heading', { name: 'Next week' });
    expect(screen.queryByRole('region', { name: /How was last night/ })).not.toBeInTheDocument();
  });
});

describe('review fixes', () => {
  test('the lunch tile and the day agree after last night changes', async () => {
    h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, SALMON, PENNE, CHOW, { ...BEEF, reheats_well: true }, COD, CURRY]);
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(within(await tile('Thursday 22')).getByText('Leftovers')).toBeInTheDocument();
    await openDay('Wed');
    await user().click(within(opts(/Wednesday/, 'Dinner')).getByRole('button', { name: 'Out tonight' }));
    await user().keyboard('{Escape}');
    expect(within(await tile('Thursday 22')).getByText('Chicken sandwich')).toBeInTheDocument();
    await openDay('Thu');
    expect(within(day(/Thursday/)).queryByRole('button', { name: /Leftover/ })).not.toBeInTheDocument();
  });

  test('a failed save after switching weeks only undoes that week', async () => {
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19' ? JSON.parse(JSON.stringify(NEXT_WEEK))
      : start === '2026-10-12' ? { week: { ...NEXT_WEEK.week, id: 'w-this', week_start: '2026-10-12', status: 'approved' }, slots: [] } : { week: null, slots: [] }));
    h.repo.saveSlots.mockImplementationOnce(() => new Promise((_r, reject) => setTimeout(() => reject(new Error('offline')), 50)));
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Mon');
    await user().click(within(opts(/Monday/, 'Dinner')).getByRole('button', { name: 'Add a guest' }));
    await user().keyboard('{Escape}');
    await user().click(screen.getByRole('tab', { name: 'This week' }));
    await act(async () => { vi.advanceTimersByTime(200); });
    await user().click(screen.getByRole('tab', { name: 'Next week' }));
    expect(within(await tile('Monday 19')).getByText(HONEY.title)).toBeInTheDocument();
  });

  test('the swap screen takes focus, and gives it back when closed', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Tue');
    const swap = within(opts(/Tuesday/, 'Dinner')).getByRole('button', { name: 'Swap' });
    await user().click(swap);
    expect(screen.getByRole('button', { name: 'Choose' })).toHaveFocus();
    await user().keyboard('{Escape}');
    expect(mealCard(day(/Tuesday/), 'Dinner')).toHaveFocus();
  });
});

describe('feedback card failures', () => {
  const THIS_WEEK = {
    week: { ...NEXT_WEEK.week, id: 'w-this', week_start: '2026-10-12', status: 'approved' as const },
    slots: [{ ...NEXT_WEEK.slots.find((s) => s.slot === 'dinner' && s.date === '2026-10-19')!, id: 'thu-dinner', plan_week_id: 'w-this', date: '2026-10-15', portions: 3 }],
  };
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-10-16T09:00:00Z')); localStorage.clear();
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-12' ? JSON.parse(JSON.stringify(THIS_WEEK))
      : start === '2026-10-19' ? JSON.parse(JSON.stringify(NEXT_WEEK)) : { week: null, slots: [] }));
  });

  test('a 👍 that fails to save is not thanked and can be tried again', async () => {
    h.repo.rateRecipe.mockRejectedValueOnce(new Error('offline'));
    render(<WeekView />, { wrapper: MemoryRouter });
    const card = await screen.findByRole('region', { name: /How was last night/ });
    await user().click(within(card).getByRole('button', { name: 'About right' }));
    await user().click(within(card).getByRole('button', { name: '👍 Have it again' }));
    await vi.waitFor(() => expect(h.repo.rateRecipe).toHaveBeenCalled());
    expect(screen.queryByText(/Thanks/)).not.toBeInTheDocument();
    expect(within(card).getByRole('button', { name: '👍 Have it again' })).toHaveAttribute('aria-pressed', 'false');
  });

  test('a portions answer that fails to save is cleared', async () => {
    h.repo.saveSlots.mockRejectedValueOnce(new Error('offline'));
    render(<WeekView />, { wrapper: MemoryRouter });
    const card = await screen.findByRole('region', { name: /How was last night/ });
    await user().click(within(card).getByRole('button', { name: 'About right' }));
    await vi.waitFor(() => expect(within(card).getByRole('button', { name: 'About right' })).toHaveAttribute('aria-pressed', 'false'));
  });
});

describe('breakfast and lunch options', () => {
  const withOptions = (breakfasts: string[], lunches?: string[]) => h.repo.getSettings.mockResolvedValue({
    weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1,
    breakfasts, lunches: lunches ?? ['Chicken sandwich', 'Egg sandwich'],
  });
  const breakfastRow = () => within(opts(/Thursday/, 'Breakfast')).getByRole('group', { name: 'Breakfast options' });

  test('breakfast is a row of photo cards from your own list', async () => {
    withOptions(['Overnight oats', 'Banana pancakes']);
    h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY,
      { ...TACOS, id: 'r-bp', slug: 'banana-pancakes', title: 'Banana pancakes', kind: 'component', hero_image_path: 'h1/hero/bp.jpg' }]);
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    expect(within(breakfastRow()).getAllByRole('button').map((b) => b.getAttribute('aria-label')))
      .toEqual(['Overnight oats', 'Banana pancakes', 'Add a breakfast']);
    expect(within(breakfastRow()).getByRole('img', { name: 'Banana pancakes' })).toHaveAttribute('src', expect.stringContaining('h1/hero/bp.jpg'));
  });

  test('+ adds a breakfast with a photo, and it can be picked straight away', async () => {
    withOptions(['Overnight oats', 'Baked oats']);
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    await user().click(within(breakfastRow()).getByRole('button', { name: 'Add a breakfast' }));
    const form = screen.getByRole('dialog', { name: 'Add a breakfast' });
    expect(within(form).getByRole('checkbox', { name: /Make a photo/ })).toBeChecked();
    await user().type(within(form).getByRole('textbox', { name: 'Name' }), ' Granola bowl ');
    await user().click(within(form).getByRole('button', { name: 'Add' }));
    expect(h.repo.addMealRecipe).toHaveBeenCalledWith('h1', 'Granola bowl', 'Breakfast');
    expect(h.repo.generateHero).toHaveBeenCalledWith('r-granola-bowl');
    expect(h.repo.saveSettings.mock.calls.at(-1)![1].breakfasts).toEqual(['Overnight oats', 'Baked oats', 'Granola bowl']);
    await user().click(await within(breakfastRow()).findByRole('button', { name: 'Granola bowl' }));
    expect(h.repo.saveSlots.mock.calls.at(-1)![0][0]).toMatchObject({ slot: 'breakfast', routine_choice: 'Granola bowl' });
  });

  test('holding a card offers to remove it from the list; a quick tap still picks it', async () => {
    withOptions(['Overnight oats', 'Baked oats', 'Eggs & porridge']);
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    const baked = within(breakfastRow()).getByRole('button', { name: 'Baked oats' });
    fireEvent.pointerDown(baked, { clientX: 10, clientY: 10 });
    await act(async () => { vi.advanceTimersByTime(700); });
    fireEvent.pointerUp(baked);
    fireEvent.click(baked);
    expect(h.repo.saveSlots).not.toHaveBeenCalled();
    const confirm = screen.getByRole('alertdialog', { name: 'Remove Baked oats?' });
    await user().click(within(confirm).getByRole('button', { name: 'Remove' }));
    expect(h.repo.saveSettings.mock.calls.at(-1)![1].breakfasts).toEqual(['Overnight oats', 'Eggs & porridge']);
    expect(within(breakfastRow()).queryByRole('button', { name: 'Baked oats' })).not.toBeInTheDocument();
  });

  test('a press that turns into a scroll does not offer removal', async () => {
    withOptions(['Overnight oats', 'Baked oats']);
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    const baked = within(breakfastRow()).getByRole('button', { name: 'Baked oats' });
    fireEvent.pointerDown(baked, { clientX: 10, clientY: 10 });
    fireEvent.scroll(breakfastRow().firstElementChild!);
    await act(async () => { vi.advanceTimersByTime(700); });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  test('right-click removes too, the last option cannot be removed, and lunch works the same way', async () => {
    withOptions(['Overnight oats'], ['Chicken sandwich', 'Egg sandwich']);
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    fireEvent.contextMenu(within(breakfastRow()).getByRole('button', { name: 'Overnight oats' }));
    expect(screen.getByRole('alertdialog', { name: "Can't remove Overnight oats" })).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'OK' }));
    const lunchRow = within(opts(/Thursday/, 'Lunch')).getByRole('group', { name: 'Lunch options' });
    await user().click(within(lunchRow).getByRole('button', { name: 'Sandwich' }));
    fireEvent.contextMenu(within(lunchRow).getByRole('button', { name: 'Egg sandwich' }));
    await user().click(within(screen.getByRole('alertdialog', { name: 'Remove Egg sandwich?' })).getByRole('button', { name: 'Remove' }));
    expect(h.repo.saveSettings.mock.calls.at(-1)![1].lunches).toEqual(['Chicken sandwich']);
    expect(within(lunchRow).getByRole('link', { name: 'Add a lunch' })).toBeInTheDocument();
  });
});

test('a day tile marks breakfast, lunch and dinner with three different colours', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  const dots = [...(await tile('Tuesday 20')).querySelectorAll('i')].map((d) => d.className.match(/\bbg-(\S+)/)?.[1]);
  expect(dots).toEqual(['yolk', 'lunch', 'accent']);
});


describe('sandwiches', () => {
  beforeEach(() => { h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, SALMON, PENNE, CHOW, { ...BEEF, reheats_well: true }, COD, CURRY]); });

  test('the sandwiches are one card; choosing it lists the fillings to pick from', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    const row = within(opts(/Thursday/, 'Lunch')).getByRole('group', { name: 'Lunch options' });
    expect(within(row).queryByRole('group', { name: 'Sandwich fillings' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Egg sandwich' })).not.toBeInTheDocument();
    await user().click(within(row).getByRole('button', { name: 'Sandwich' }));
    const fillings = within(row).getByRole('group', { name: 'Sandwich fillings' });
    expect(within(fillings).getAllByRole('button').map((b) => b.textContent))
      .toEqual(['Chicken', 'Roast beef', 'Egg', 'Tuna & sweetcorn', '+ Add a filling']);
    await user().click(within(fillings).getByRole('button', { name: 'Egg sandwich' }));
    expect(h.repo.saveSlots.mock.calls.at(-1)![0][0]).toMatchObject({ slot: 'lunch', routine_choice: 'Egg sandwich' });
    expect(within(row).getByRole('button', { name: 'Sandwich' })).toHaveAttribute('aria-pressed', 'true');
    await user().click(within(row).getByRole('button', { name: 'Poke bowl' }));
    expect(within(row).queryByRole('group', { name: 'Sandwich fillings' })).not.toBeInTheDocument();
    expect(within(within(row).getByRole('group', { name: 'Poke bowl fillings' })).getAllByRole('button').map((b) => b.textContent))
      .toEqual(['Tuna', 'Mexican beef', 'Chicken', 'Salmon', '+ Add a poke bowl']);
  });

  test('a new filling is added as a sandwich', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Thu');
    await user().click(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Sandwich' }));
    await user().click(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: /Add a filling/ }));
    const form = screen.getByRole('dialog', { name: 'Add a filling' });
    await user().type(within(form).getByRole('textbox', { name: 'Name' }), 'Halloumi');
    await user().click(within(form).getByRole('button', { name: 'Add' }));
    expect(h.repo.addMealRecipe).toHaveBeenCalledWith('h1', 'Halloumi sandwich', 'Lunch');
  });
});


test('the Poke bowl card suggests the one you have had least this week', async () => {
  h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
    ? { ...NEXT_WEEK, slots: NEXT_WEEK.slots.map((s) => (s.slot !== 'lunch' ? s
      : s.date === '2026-10-21' ? { ...s, routine_choice: 'Tuna poke bowl' }
        : s.date === '2026-10-23' ? { ...s, routine_choice: 'Mexican beef poke bowl' } : s)) }
    : { week: null, slots: [] }));
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Thu');
  await user().click(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Poke bowl' }));
  expect(h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-22' && s.slot === 'lunch')).toMatchObject({ routine_choice: 'Chicken poke bowl' });
  expect(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Chicken poke bowl' })).toHaveAttribute('aria-pressed', 'true');
});

test("a dinner that is also tomorrow's lunch says so in the day", async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Mon');
  expect(within(day(/Monday/)).getByText(/3(\.0)? portions \+ 3(\.0)? for Tuesday's lunch/)).toBeInTheDocument();
});

describe('batch and freeze', () => {
  const sauce = { name: 'Honey chilli sauce', group: 'The meat', steps: ['The bulk sauce'], makes: 4, freezer_days: 90 };
  const frozen = (portions: number) => [{ id: 'p1', household_id: 'h1', recipe_id: 'r-honey', name: 'Honey chilli sauce', portions, location: 'freezer' as const, made_on: '2026-10-01', use_by: '2026-12-30' }];
  beforeEach(() => { h.repo.listRecipes.mockResolvedValue([{ ...HONEY, batch: sauce }, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY]); });

  test('with nothing frozen, a batch dinner offers to make extra and freeze it', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Mon');
    const make = within(opts(/Monday/, 'Dinner')).getByRole('switch', { name: 'Make 4× the honey chilli sauce and freeze 3' });
    expect(make).toHaveAttribute('aria-checked', 'false');
    await user().click(make);
    expect(h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-19' && s.slot === 'dinner')).toMatchObject({ batch: 'make' });
  });

  test('with portions frozen, it offers to use one', async () => {
    h.repo.listPrepared.mockResolvedValue(frozen(2));
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Mon');
    await user().click(within(opts(/Monday/, 'Dinner')).getByRole('switch', { name: 'Use honey chilli sauce from the freezer (2 left)' }));
    expect(h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-19' && s.slot === 'dinner')).toMatchObject({ batch: 'frozen' });
  });

  test('two dinners of the same recipe and one frozen portion: only the first uses it, the other offers to make', async () => {
    h.repo.listPrepared.mockResolvedValue(frozen(1));
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
      ? { ...NEXT_WEEK, slots: NEXT_WEEK.slots.map((s) => (s.slot !== 'dinner' ? s
        : s.date === '2026-10-19' ? { ...s, batch: 'frozen' as const }
          : s.date === '2026-10-22' ? { ...s, recipe_id: 'r-honey' } : s)) }
      : { week: null, slots: [] }));
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Mon');
    expect(within(opts(/Monday/, 'Dinner')).getByRole('switch', { name: /^Use honey chilli sauce from the freezer/ })).toHaveAttribute('aria-checked', 'true');
    await openDay('Thu');
    expect(within(opts(/Thursday/, 'Dinner')).getByRole('switch', { name: 'Make 4× the honey chilli sauce and freeze 3' })).toBeInTheDocument();
    expect(within(opts(/Thursday/, 'Dinner')).queryByRole('switch', { name: /^Use / })).not.toBeInTheDocument();
  });
});

test('after a batch night, the feedback card asks whether the batch went in the freezer', async () => {
  vi.setSystemTime(new Date('2026-10-20T08:00:00Z')); // Tuesday morning: last night was Monday's honey chicken
  const sauce = { name: 'Honey chilli sauce', group: 'The meat', steps: [], makes: 4, freezer_days: 90 };
  h.repo.listRecipes.mockResolvedValue([{ ...HONEY, batch: sauce }, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY]);
  h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
    ? { ...NEXT_WEEK, week: { ...NEXT_WEEK.week, status: 'approved' }, slots: NEXT_WEEK.slots.map((s) => (s.slot === 'dinner' && s.date === '2026-10-19' ? { ...s, batch: 'make' as const } : s)) }
    : { week: null, slots: [] }));
  render(<WeekView />, { wrapper: MemoryRouter });
  const card = await screen.findByRole('region', { name: /How was last night's/ });
  await user().click(within(card).getByRole('button', { name: 'Yes, 3 portions frozen' }));
  expect(h.repo.addPrepared).toHaveBeenCalledWith('h1', { recipe_id: 'r-honey', name: 'Honey chilli sauce', portions: 3, location: 'freezer', made_on: '2026-10-19', use_by: '2027-01-17' });
  expect(h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-19' && s.slot === 'dinner')).toMatchObject({ batch: 'made' });
});

test("changing a frozen-batch dinner (out tonight, swap) drops its batch plan, so the freezer check doesn't ask about it", async () => {
  h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
    ? { ...NEXT_WEEK, slots: NEXT_WEEK.slots.map((s) => (s.slot === 'dinner' && s.date === '2026-10-19' ? { ...s, batch: 'frozen' as const } : s)) }
    : { week: null, slots: [] }));
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Mon');
  await user().click(within(opts(/Monday/, 'Dinner')).getByRole('button', { name: 'Out tonight' }));
  expect(h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-19' && s.slot === 'dinner')).toMatchObject({ mode: 'out', batch: null });
});

describe('batch question, review fixes', () => {
  const sauce = { name: 'Honey chilli sauce', group: 'The meat', steps: [], makes: 4, freezer_days: 90 };
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-10-20T08:00:00Z'));
    h.repo.listRecipes.mockResolvedValue([{ ...HONEY, batch: sauce }, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY]);
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
      ? { ...NEXT_WEEK, week: { ...NEXT_WEEK.week, status: 'approved' }, slots: NEXT_WEEK.slots.map((s) => (s.slot === 'dinner' && s.date === '2026-10-19' ? { ...s, batch: 'make' as const } : s)) }
      : { week: null, slots: [] }));
  });

  test('a retry after a failed save never adds the batch to the freezer twice', async () => {
    h.repo.saveSlots.mockRejectedValueOnce(new Error('offline'));
    render(<WeekView />, { wrapper: MemoryRouter });
    const card = await screen.findByRole('region', { name: /How was last night's/ });
    await user().click(within(card).getByRole('button', { name: 'Yes, 3 portions frozen' }));
    await user().click(await within(card).findByRole('button', { name: 'Yes, 3 portions frozen' }));
    expect(h.repo.addPrepared).toHaveBeenCalledTimes(1);
  });

  test("No clears the batch plan rather than saying it was frozen", async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    const card = await screen.findByRole('region', { name: /How was last night's/ });
    await user().click(within(card).getByRole('button', { name: 'No' }));
    expect(h.repo.addPrepared).not.toHaveBeenCalled();
    expect(h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-19' && s.slot === 'dinner')).toMatchObject({ batch: null });
  });
});

describe("Sainsbury's and Cookidoo ticks on the week tile", () => {
  const approved = { ...NEXT_WEEK, week: { ...NEXT_WEEK.week, status: 'approved' as const, approved_at: '2026-10-16T19:00:00Z' } };
  const basket = (delivery: 'sun' | 'tue', status: 'requested' | 'filling' | 'done' | 'failed') =>
    ({ id: `b-${delivery}`, plan_week_id: 'w-next', delivery, status, requested_at: '2026-10-17T09:00:00Z', finished_at: null, summary: null });
  const show = async (runs: ReturnType<typeof basket>[], settings: { shops_per_week?: 1 | 2 } = {}) => {
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19' ? approved : { week: null, slots: [] }));
    h.repo.getRuns.mockResolvedValue(runs);
    h.repo.getSettings.mockResolvedValue({ weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1, ...settings });
    render(<WeekView />, { wrapper: MemoryRouter });
    return screen.findByRole('list', { name: 'Where this week has got to' });
  };

  test('before anything is sent, both say not yet', async () => {
    const list = await show([]);
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(["○ Sainsbury's: not filled yet", '○ Cookidoo: not synced yet']);
  });

  test("both deliveries filled is ✓ In Sainsbury's; one filled says which", async () => {
    expect(await show([basket('sun', 'done'), basket('tue', 'done')])).toHaveTextContent("✓ In Sainsbury's");
  });

  test('with a top-up shop, the Sunday Sainsbury\'s fill is all there is (the top-up is never filled)', async () => {
    expect(await show([basket('sun', 'done')])).toHaveTextContent("✓ In Sainsbury's");
  });

  test('a fill under way, waiting or failed says so', async () => {
    expect(await show([basket('sun', 'filling')])).toHaveTextContent("Sainsbury's: filling…");
  });

  test('with one shop a week, the Sunday fill is enough', async () => {
    expect(await show([basket('sun', 'done')], { shops_per_week: 1 })).toHaveTextContent("✓ In Sainsbury's");
  });

  test('a draft week shows no ticks', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await screen.findByText("Next week's menu is ready");
    expect(screen.queryByRole('list', { name: 'Where this week has got to' })).not.toBeInTheDocument();
  });
});

test('a roast dinner says so on its tile and opens the builder with that combination', async () => {
  h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
    ? { ...NEXT_WEEK, slots: NEXT_WEEK.slots.map((s) => (s.slot === 'dinner' && s.date === '2026-10-25'
      ? { ...s, mode: 'cook' as const, recipe_id: 'r-doner', portions: 6, roast: { main: 'beef', sides: ['goose-fat-roasties', 'roast-gravy'], people: 6, serve: '13:30' } } : s)) }
    : { week: null, slots: [] }));
  render(<WeekView />, { wrapper: MemoryRouter });
  expect(within(await tile('Sunday 25')).getByText('Roast · beef')).toBeInTheDocument();
  await openDay('Sun');
  const link = within(day(/Sunday/)).getByRole('link', { name: /^Dinner: Sunday roast · beef · 6 people · 13:30/ });
  expect(link).toHaveAttribute('href', '/recipes/roast?main=beef&sides=goose-fat-roasties%2Croast-gravy&people=6&serve=13%3A30');
});

test('changing a roast dinner (out tonight, swap) drops the roast, so its sides are no longer bought', async () => {
  h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
    ? { ...NEXT_WEEK, slots: NEXT_WEEK.slots.map((s) => (s.slot === 'dinner' && s.date === '2026-10-24'
      ? { ...s, roast: { main: 'beef', sides: ['goose-fat-roasties'], people: 6, serve: '13:30' } } : s)) }
    : { week: null, slots: [] }));
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Sat');
  await user().click(within(opts(/Saturday/, 'Dinner')).getByRole('button', { name: 'Out tonight' }));
  expect(h.repo.saveSlots.mock.calls.at(-1)![0].find((s) => s.date === '2026-10-24' && s.slot === 'dinner')).toMatchObject({ mode: 'out', roast: null });
});

test('a dinner can trade places with another day', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Tue');
  await user().click(within(opts(/Tuesday/, 'Dinner')).getByRole('button', { name: 'Move to another day' }));
  const pick = within(opts(/Tuesday/, 'Dinner')).getByRole('group', { name: 'Swap with' });
  await user().click(within(pick).getByRole('button', { name: /Wednesday.*Soy & Ginger Beef/ }));
  const saved = h.repo.saveSlots.mock.calls.at(-1)![0];
  expect(saved.find((s) => s.date === '2026-10-20' && s.slot === 'dinner')).toMatchObject({ recipe_id: 'r-beef', locked: true });
  expect(saved.find((s) => s.date === '2026-10-21' && s.slot === 'dinner')).toMatchObject({ recipe_id: 'r-salmon', locked: true });
  expect(within(day(/Tuesday/)).getByRole('link', { name: /^Dinner: Soy & Ginger Beef/ })).toBeInTheDocument();
});

test('the fillings stay folded away until you tap the card, even when a sandwich is picked', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Thu');
  expect(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Sandwich' })).toHaveAttribute('aria-pressed', 'true');
  expect(within(opts(/Thursday/, 'Lunch')).queryByRole('group', { name: 'Sandwich fillings' })).not.toBeInTheDocument();
  await user().click(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Sandwich' }));
  expect(within(opts(/Thursday/, 'Lunch')).getByRole('group', { name: 'Sandwich fillings' })).toBeInTheDocument();
  expect(h.repo.saveSlots).not.toHaveBeenCalled();
  await user().click(within(opts(/Thursday/, 'Lunch')).getByRole('button', { name: 'Sandwich' }));
  expect(within(opts(/Thursday/, 'Lunch')).queryByRole('group', { name: 'Sandwich fillings' })).not.toBeInTheDocument();
});

describe('the approved pop-up', () => {
  async function openApproved(runs: BasketRun[] = []) {
    const week = await h.repo.getWeek('h1', '2026-10-19');
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19'
      ? { ...week, week: { ...week.week!, status: 'approved', approved_at: '2026-10-17T12:59:00Z' } } : { week: null, slots: [] }));
    h.repo.getRuns.mockResolvedValue(runs);
    h.repo.getCookidooRun.mockResolvedValue({ id: 'c1', plan_week_id: 'w-next', status: 'done', requested_at: '2026-10-17T13:00:00Z', started_at: null, finished_at: null, summary: null });
    render(<WeekView />, { wrapper: MemoryRouter });
    await user().click(await screen.findByRole('button', { name: /✓ Approved/ }));
    return screen.getByRole('dialog', { name: 'Next week: approved' });
  }
  const run = (delivery: 'sun' | 'tue', status: BasketRun['status'], summary: string | null = null): BasketRun =>
    ({ id: `run-${delivery}`, plan_week_id: 'w-next', delivery, status, requested_at: '2026-10-17T13:00:00Z', finished_at: null, summary });

  test("shows where Sainsbury's and Cookidoo have got to, and sends a delivery to Sainsbury's again", async () => {
    const pop = await openApproved([run('sun', 'failed', 'Sainsbury\'s was signed out'), run('tue', 'done')]);
    const sun = within(pop).getByRole('group', { name: "Sainsbury's" });
    expect(within(pop).queryByRole('group', { name: /Tuesday/ })).not.toBeInTheDocument();
    expect(sun).toHaveTextContent(/signed out/);
    expect(within(pop).getByRole('group', { name: 'Cookidoo' })).toHaveTextContent('✓ In Cookidoo');
    await user().click(within(sun).getByRole('button', { name: "Send to Sainsbury's again" }));
    expect(h.repo.requestRun).toHaveBeenCalledWith('w-next', 'sun', true);
    expect(within(sun).getByText(/waiting for Claude/)).toBeInTheDocument();
  });

  test('a delivery never sent points to the Shop tab, where the freezer check is', async () => {
    const pop = await openApproved([]);
    const sun = within(pop).getByRole('group', { name: "Sainsbury's" });
    expect(within(sun).queryByRole('button', { name: /Send to Sainsbury's/ })).not.toBeInTheDocument();
    expect(within(sun).getByRole('link', { name: 'Open the Shop tab' })).toBeInTheDocument();
  });

  test('syncs Cookidoo again', async () => {
    const pop = await openApproved([run('sun', 'done'), run('tue', 'done')]);
    await user().click(within(pop).getByRole('button', { name: 'Sync Cookidoo again' }));
    expect(h.repo.requestCookidooSync).toHaveBeenCalledWith('w-next');
  });

  test('Back to draft asks first, then makes the week a draft again', async () => {
    const pop = await openApproved([run('sun', 'done')]);
    await user().click(within(pop).getByRole('button', { name: 'Back to draft' }));
    expect(within(pop).getByText(/stays in your Sainsbury's trolley/)).toBeInTheDocument();
    expect(h.repo.unapproveWeek).not.toHaveBeenCalled();
    await user().click(within(pop).getByRole('button', { name: 'Yes, back to draft' }));
    expect(h.repo.unapproveWeek).toHaveBeenCalledWith('w-next');
    expect(await screen.findByRole('button', { name: 'Approve week' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: /approved/ })).not.toBeInTheDocument();
  });
});

test('a 5-day week still shows a Sunday that has a dinner (a roast added from the builder)', async () => {
  h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
    ? { week: { ...NEXT_WEEK.week!, days: 5 as const }, slots: [...NEXT_WEEK.slots.filter((s) => s.date <= '2026-10-23'),
      { ...NEXT_WEEK.slots.find((s) => s.date === '2026-10-25' && s.slot === 'dinner')!, recipe_id: 'r-doner', mode: 'cook' as const, roast: { main: 'beef', sides: [], people: 8, serve: '13:30' } }] }
    : { week: null, slots: [] }));
  render(<WeekView />, { wrapper: MemoryRouter });
  expect(await tile('Sunday 25')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Saturday 24/ })).not.toBeInTheDocument();
});

test("on a planned day, a Today's cooking card links to /today, with no start time", async () => {
  vi.setSystemTime(new Date('2026-10-19T12:00:00Z')); // Monday of the planned week
  h.repo.getSettings.mockResolvedValue({ weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1, hour_start: '17:45' });
  render(<WeekView />, { wrapper: MemoryRouter });
  const card = await screen.findByRole('link', { name: /^Today's cooking/ });
  expect(card).not.toHaveTextContent('17:45');
  expect(card).toHaveAttribute('href', '/today');
  expect(card).toHaveTextContent('Almond-Crusted Honey Chilli Chicken');
});

test('the Week tab links to Claude to ask about the plan', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  const link = await screen.findByRole('link', { name: /Ask Claude/ });
  expect(link).toHaveAttribute('href', 'https://claude.ai/new');
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noreferrer');
});

test('coming back to the app (from the Claude app, say) loads the week again, so a plan saved there shows up', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await screen.findByRole('heading', { name: /week/i });
  await screen.findAllByRole('button', { name: /Mon|Tue|Wed/ });
  const before = h.repo.getWeek.mock.calls.length;
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(h.repo.getWeek.mock.calls.length).toBeGreaterThan(before);
});

test('tapping back into the app beside the Claude app (an iPad split screen, still visible) loads the week again', async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await screen.findAllByRole('button', { name: /Mon|Tue|Wed/ });
  const before = h.repo.getWeek.mock.calls.length;
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(h.repo.getWeek.mock.calls.length).toBeGreaterThan(before);
});

describe("a day's hour: prep for the next day", () => {
  const prep = (title: string, must = false) => ({ id: title, phase: 'prep_8pm' as const, position: 1, at_minute: null, title, body: 'Do it.', machine: null, settings: null, timer_minutes: 5, image_path: null, image_source: null, needs_night_before: must });
  const salmon = (steps: ReturnType<typeof prep>[]) => ({ ...HONEY, id: 'r-salmon', title: 'Miso Salmon', steps: [...steps, ...HONEY.steps.filter((s) => s.phase === 'finish')] });

  test("a day sheet offers the next day's dinner prep as recommended, and unticking saves on_the_day on that dinner", async () => {
    h.repo.getRecipe.mockImplementation(async (id: string) => (id === 'r-salmon' ? salmon([prep('Make the dressing')]) : id === 'r-honey' ? HONEY : null));
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Mon');
    const hour = await within(day(/Monday/)).findByRole('region', { name: 'Prep for the next day' });
    const sw = within(hour).getByRole('switch', { name: "Prep for Tuesday's Miso Salmon (recommended)" });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await user().click(sw);
    expect(h.repo.setPrepAhead).toHaveBeenCalledWith('2026-10-20-dinner', 'on_the_day');
    expect(within(hour).getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  });

  test("Sunday's sheet offers Monday's prep from next week", async () => {
    h.repo.getRecipe.mockImplementation(async (id: string) => (id === 'r-honey' ? { ...HONEY, title: 'Honey Chicken' } : null));
    vi.setSystemTime(new Date('2026-10-14T12:00:00Z')); // Wednesday: this week is 12–18 Oct, next week starts Monday 19th
    const thisWeek = { week: { ...NEXT_WEEK.week, id: 'w-this', week_start: '2026-10-12', status: 'approved' as const },
      slots: NEXT_WEEK.slots.map((s) => ({ ...s, id: `t-${s.id}`, plan_week_id: 'w-this', date: s.date.replace(/2026-10-(\d+)/, (_m, d) => `2026-10-${String(Number(d) - 7).padStart(2, '0')}`) })) };
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-12' ? thisWeek : start === '2026-10-19' ? NEXT_WEEK : { week: null, slots: [] }));
    render(<WeekView />, { wrapper: MemoryRouter });
    await user().click(await screen.findByRole('tab', { name: 'This week' }));
    await openDay('Sun');
    const hour = await within(day(/Sunday/)).findByRole('region', { name: 'Prep for the next day' });
    await user().click(within(hour).getByRole('switch', { name: "Prep for Monday's Honey Chicken (recommended)" }));
    expect(h.repo.setPrepAhead).toHaveBeenCalledWith('2026-10-19-dinner', 'on_the_day');
  });

  test('must-do prep shows as a line with no tick, and a day before leftovers shows no prep', async () => {
    h.repo.getRecipe.mockImplementation(async (id: string) => (id === 'r-salmon' ? salmon([prep('Marinate the salmon', true)]) : id === 'r-honey' ? HONEY : null));
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Mon');
    const hour = await within(day(/Monday/)).findByRole('region', { name: 'Prep for the next day' });
    expect(within(hour).getByText('Needs the night before: Marinate the salmon')).toBeInTheDocument();
    expect(within(hour).queryByRole('switch')).not.toBeInTheDocument();
    await openDay('Sat');
    expect(within(day(/Saturday/)).queryByRole('region', { name: 'Prep for the next day' })).not.toBeInTheDocument();
  });
});

describe('previewing the cooking from the planner', () => {
  test("a day's sheet links to that day's cooking and says its time", async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Tue');
    expect(within(day(/Tuesday/)).getByRole('link', { name: 'Preview the cooking' })).toHaveAttribute('href', '/today?day=2026-10-20');
    // At the top of the day, before the meals.
    expect(within(day(/Tuesday/)).getAllByRole('link')[0]).toHaveAccessibleName('Preview the cooking');
    expect(within(day(/Tuesday/)).getByText('Cooking time: an hour')).toBeInTheDocument();
  });

  test("a day given more time this week says so; the next day keeps its own", async () => {
    h.repo.getWeek.mockImplementation(async (_hid: string, start: string) => (start === '2026-10-19'
      ? { ...NEXT_WEEK, week: { ...NEXT_WEEK.week!, cooking_minutes: { '2026-10-20': 120 } } }
      : { week: null, slots: [] }));
    h.repo.getSettings.mockResolvedValue({ weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1, cooking_minutes: { wed: 90 } });
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Tue');
    expect(within(day(/Tuesday/)).getByText('Cooking time: 2 hours')).toBeInTheDocument();
    await openDay('Wed');
    expect(within(day(/Wednesday/)).getByText('Cooking time: an hour and a half')).toBeInTheDocument();
  });

  test("?day= opens that day's sheet", async () => {
    render(<MemoryRouter initialEntries={['/week?day=2026-10-21']}><WeekView /></MemoryRouter>);
    expect(await screen.findByRole('dialog', { name: /Wednesday/ })).toBeInTheDocument();
  });
});

test("a ?day= that isn't a real date, or isn't in this week or next, opens nothing and doesn't break the Week tab", async () => {
  for (const bad of ['2026-13-01', 'x', '2026-02-30', '2026-09-01']) {
    const { unmount } = render(<MemoryRouter initialEntries={[`/week?day=${bad}`]}><WeekView /></MemoryRouter>);
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    unmount();
  }
});

describe('daily balance', () => {
  const N = { protein_g: 30, fibre_g: 5, veg_portions: 1, fruit_portions: 0, healthy_fat: false, oily_fish: false, legumes: false, red_meat: false, processed_meat: false };
  const estimated = () => {
    h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY].map((r) => ({ ...r, nutrition: N })));
    // Every breakfast and lunch name has an estimate.
    h.repo.getSettings.mockResolvedValue({ weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1,
      routine_nutrition: new Proxy({}, { get: () => N }) });
  };

  test('the week stays calm: tiles show the meals only, and there is no week strip', async () => {
    estimated();
    render(<WeekView />, { wrapper: MemoryRouter });
    await tile('Monday 19');
    expect(screen.queryByText(/^Low:/)).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: "This week's balance" })).not.toBeInTheDocument();
  });

  test('with no estimates yet, tiles say nothing about balance and there is no week strip', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await tile('Monday 19');
    expect(screen.queryByText(/^Low:/)).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: "This week's balance" })).not.toBeInTheDocument();
  });

  test("the day sheet shows the day's markers, the snacks about and what's made", async () => {
    estimated();
    const week = await h.repo.getWeek('h1', '2026-10-19');
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19'
      ? { ...week, snacks: [{ id: 's1', recipe_id: TACOS.id, make_date: '2026-10-19', batches: 1 }] }
      : { week: null, slots: [], snacks: [] }));
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Monday 19');
    const balance = within(screen.getByRole('dialog')).getByRole('region', { name: 'Balance' });
    expect(within(balance).getByText('Make today:').parentElement).toHaveTextContent(`Make today: ${TACOS.title}`);
    expect(within(balance).getByText('Snacks about:').parentElement).toHaveTextContent(`Snacks about: ${TACOS.title}`);
    const markers = within(balance).getByRole('list');
    expect(within(markers).getByText('Breakfast protein').closest('li')).toHaveTextContent('OK');
    expect(within(markers).getByText('Fibre').closest('li')).toHaveTextContent('Low');
  });

});

describe('each person against their targets', () => {
  const N = { protein_g: 20, fibre_g: 5, veg_portions: 1, fruit_portions: 0, healthy_fat: false, oily_fish: false, legumes: false, red_meat: false, processed_meat: false,
    kcal: 500, fat_g: 20, sat_fat_g: 5, carbs_g: 50, sugars_g: 10, free_sugars_g: 4, salt_g: 1 };
  beforeEach(() => {
    h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY].map((r) => ({ ...r, nutrition: N })));
    h.repo.getSettings.mockResolvedValue({ weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1,
      routine_nutrition: new Proxy({}, { get: () => N }) });
    h.repo.listMembers.mockResolvedValue([{ ...YOU, targets: { kcal: 2000, protein_g: 90, free_sugars_g: 30 } }, { ...PARTNER, targets: {} }, TODDLER]);
  });

  test("the day sheet has a column for each person, with their totals against their targets", async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Monday 19');
    const table = within(screen.getByRole('dialog')).getByRole('table', { name: 'Each person' });
    expect(within(table).getByRole('columnheader', { name: 'You' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Toddler' })).toBeInTheDocument();
    const protein = within(table).getByRole('row', { name: /^Protein/ });
    expect(protein).toHaveTextContent('75 / 90g'); // 3 meals × 20g × 1.25
    expect(within(table).getByRole('row', { name: /^Calories/ })).toHaveTextContent('1875 / 2000');
  });

  test("each meal on the day sheet shows its numbers for an adult's share", async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Monday 19');
    const dialog = screen.getByRole('dialog');
    const lines = within(dialog).getAllByText(/^Each adult:/);
    expect(lines).toHaveLength(3); // dinner, lunch, breakfast
    expect(lines[0]).toHaveTextContent('Each adult: 625 kcal · 25g protein · 25g fat · 63g carbs · 5g free sugars · 6g fibre');
  });

  test('a tile never says who is off target', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await tile('Monday 19');
    expect(screen.queryByText(/Under protein/)).not.toBeInTheDocument();
  });

  test("each meal lists each person's partners, and there's no per-person snack nudge", async () => {
    const egg = { ...TACOS, id: 'r-egg', slug: 'boiled-egg', title: 'Boiled egg', kind: 'snack' as const, keeps_days: 5, toddler_ok: true, nutrition: { ...N, protein_g: 6, kcal: 75 } };
    h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, SALMON, PENNE, CHOW, BEEF, COD, CURRY].map((r) => ({ ...r, nutrition: N })).concat([egg]));
    h.repo.getSettings.mockResolvedValue({ weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1,
      routine_nutrition: new Proxy({}, { get: () => N }), meal_partners: { 'Overnight oats': { [YOU.id]: [{ recipe: 'boiled-egg', qty: 2 }], [PARTNER.id]: [{ recipe: 'boiled-egg', qty: 1 }] } } });
    render(<WeekView />, { wrapper: MemoryRouter });
    await openDay('Monday 19');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/^With it:/)).toHaveTextContent('With it: You 2 × Boiled egg · Partner 1 × Boiled egg');
    expect(within(dialog).queryByRole('region', { name: 'Suggestion' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: '+ Add a snack' })).not.toBeInTheDocument();
  });

  test('a draft lists the meal partners Claude proposed with it', async () => {
    const week = await h.repo.getWeek('h1', '2026-10-19');
    h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, { ...TACOS, id: 'r-egg', slug: 'boiled-egg', title: 'Boiled egg', kind: 'snack' }]);
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19'
      ? { ...week, week: { ...week.week!, status: 'draft' as const, new_partners: { 'Overnight oats': { [YOU.id]: [{ recipe: 'boiled-egg', qty: 2 }] } } } }
      : { week: null, slots: [] }));
    render(<WeekView />, { wrapper: MemoryRouter });
    const box = await screen.findByRole('region', { name: 'New meal partners' });
    expect(box).toHaveTextContent('Overnight oats now comes with 2 × Boiled egg for You');
  });
});

test("a planned leftover lunch can be held and swapped for another lunch", async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Tue');
  const tue = day(/Tuesday/);
  expect(within(mealCard(tue, 'Lunch')).getByText('Hold for options')).toBeInTheDocument();
  const row = within(opts(/Tuesday/, 'Lunch')).getByRole('group', { name: 'Lunch options' });
  expect(within(row).getByRole('button', { name: /Leftover/ })).toHaveAttribute('aria-pressed', 'true');
  await user().click(within(row).getByRole('button', { name: 'Poke bowl' }));
  const saved = h.repo.saveSlots.mock.calls.at(-1)![0].find((s: MealSlot) => s.date === '2026-10-20' && s.slot === 'lunch')!;
  expect(saved).toMatchObject({ mode: 'routine', recipe_id: null, source_date: null });
  expect(saved.routine_choice).toMatch(/poke bowl/i);
});

test("a lunch's + opens the recipes to pick that day's lunch from", async () => {
  render(<WeekView />, { wrapper: MemoryRouter });
  await openDay('Thu');
  const row = within(opts(/Thursday/, 'Lunch')).getByRole('group', { name: 'Lunch options' });
  expect(within(row).getByRole('link', { name: 'Add a lunch' })).toHaveAttribute('href', '/recipes?lunch=2026-10-22');
});

describe("the week's snacks", () => {
  const egg = { ...TACOS, id: 'r-egg', slug: 'boiled-egg', title: 'Boiled egg', kind: 'snack' as const, keeps_days: 5, toddler_ok: true, base_portions: 6 };
  const hummus = { ...TACOS, id: 'r-hummus', slug: 'hummus', title: 'Hummus', kind: 'snack' as const, keeps_days: 1, toddler_ok: true, base_portions: 4 };
  const apple = { ...TACOS, id: 'r-apple', slug: 'apple', title: 'Apple & almonds', kind: 'snack' as const, quick: true, base_portions: 1 };
  const withSnacks = async (snacks: WeekSnack[], status: 'draft' | 'approved' = 'draft') => {
    const week = await h.repo.getWeek('h1', '2026-10-19');
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19'
      ? { ...week, week: { ...week.week!, status }, snacks } : { week: null, slots: [], snacks: [] }));
  };
  beforeEach(() => { h.repo.listRecipes.mockResolvedValue([HONEY, DONER, TACOS, egg, hummus, apple]); });

  test('the Snacks tile lists each snack and its make days', async () => {
    await withSnacks([{ id: 's1', recipe_id: 'r-egg', make_date: '2026-10-18', batches: 1 }, { id: 's2', recipe_id: 'r-egg', make_date: '2026-10-21', batches: 1 },
      { id: 's3', recipe_id: 'r-apple', make_date: '2026-10-20', batches: 2 }]);
    render(<WeekView />, { wrapper: MemoryRouter });
    const tile = await screen.findByRole('button', { name: 'Snacks' });
    expect(tile).toHaveTextContent('Boiled egg · Sun 18, Wed');
    expect(tile).toHaveTextContent('Apple & almonds · Tue');
  });

  test('with none picked, the tile says so', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    expect(await screen.findByRole('button', { name: 'Snacks' })).toHaveTextContent('None picked yet');
  });

  test('picking a make day adds the snack; tapping it again takes it off', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await user().click(await screen.findByRole('button', { name: 'Snacks' }));
    const sheet = screen.getByRole('dialog', { name: "This week's snacks" });
    const days = within(within(sheet).getByRole('region', { name: 'Boiled egg' })).getByRole('group', { name: 'Make Boiled egg on' });
    // The Sunday before the week, then Monday to Sunday (two Sundays, so they carry the date).
    expect(within(days).getAllByRole('button').map((b) => b.textContent)).toEqual(['Sun 18', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun 25']);
    await user().click(within(days).getByRole('button', { name: 'Sunday 18' }));
    expect(h.repo.addWeekSnack).toHaveBeenCalledWith('w-next', { recipe_id: 'r-egg', make_date: '2026-10-18', batches: 1 });
    expect(within(days).getByRole('button', { name: 'Sunday 18' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(sheet).getByText('Made Sunday, lasts to Thursday')).toBeInTheDocument();
    await user().click(within(days).getByRole('button', { name: 'Sunday 18' }));
    expect(h.repo.removeWeekSnack).toHaveBeenCalledWith('ws-r-egg-2026-10-18');
    expect(screen.getByRole('button', { name: 'Snacks' })).toHaveTextContent('None picked yet');
  });

  test('batches change on every make day of that snack', async () => {
    await withSnacks([{ id: 's1', recipe_id: 'r-hummus', make_date: '2026-10-19', batches: 1 }, { id: 's2', recipe_id: 'r-hummus', make_date: '2026-10-21', batches: 1 }]);
    render(<WeekView />, { wrapper: MemoryRouter });
    await user().click(await screen.findByRole('button', { name: 'Snacks' }));
    const row = within(screen.getByRole('dialog')).getByRole('region', { name: 'Hummus' });
    expect(row).toHaveTextContent('1 batch each time');
    expect(row).toHaveTextContent('Made Monday, lasts to Monday · Made Wednesday, lasts to Wednesday');
    await user().click(within(row).getByRole('button', { name: 'More batches of Hummus' }));
    expect(h.repo.setWeekSnackBatches).toHaveBeenCalledWith(['s1', 's2'], 1.5);
    expect(row).toHaveTextContent('1½ batches each time');
  });

  test('a quick snack is bought for a day, not made', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await user().click(await screen.findByRole('button', { name: 'Snacks' }));
    const row = within(screen.getByRole('dialog')).getByRole('region', { name: 'Apple & almonds' });
    expect(row).toHaveTextContent('Bought, not made');
    expect(within(row).getByRole('group', { name: 'Buy Apple & almonds on' })).toBeInTheDocument();
  });

  test('approving a draft goes through the snacks first', async () => {
    render(<WeekView />, { wrapper: MemoryRouter });
    await user().click(await screen.findByRole('button', { name: 'Approve week' }));
    const sheet = screen.getByRole('dialog', { name: "This week's snacks" });
    expect(h.repo.approveWeek).not.toHaveBeenCalled();
    await user().click(within(sheet).getByRole('button', { name: 'Approve week' }));
    expect(h.repo.approveWeek).toHaveBeenCalledWith('w-next');
    expect(await screen.findByRole('dialog', { name: 'Your shopping' })).toBeInTheDocument();
  });

  test("on an approved week, a snack added after that delivery's basket was filled goes on the Spar list", async () => {
    h.repo.getRuns.mockResolvedValue([{ id: 'b1', plan_week_id: NEXT_WEEK.week.id, delivery: 'sun', status: 'done', summary: null, empty_first: false }] as never);
    h.repo.getRecipe.mockResolvedValue({ ...egg, ingredients: [{ id: 'i1', name: 'eggs', qty: 6, unit: '', qty_approx: false, note: null, group_name: null, position: 1 }], steps: [] } as never);
    await withSnacks([], 'approved');
    render(<WeekView />, { wrapper: MemoryRouter });
    await user().click(await screen.findByRole('button', { name: 'Snacks' }));
    const days = within(screen.getByRole('dialog')).getByRole('group', { name: 'Make Boiled egg on' });
    await user().click(within(days).getByRole('button', { name: 'Monday 19' }));
    await vi.waitFor(() => expect(h.repo.addQuick).toHaveBeenCalledWith('h1', '6 eggs', "For Monday's snack"));
  });
});
