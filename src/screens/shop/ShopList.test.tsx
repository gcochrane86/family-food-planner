import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { fakeRepo, type FakeRepo } from '../../test/fakeRepo';
import { DONER, HONEY, NEXT_WEEK } from '../../test/fixtures';
import type { MealSlot, RecipeDetail } from '../../lib/types';
import ShopList from './ShopList';

const h = vi.hoisted(() => ({ repo: null as unknown as FakeRepo }));
vi.mock('../../lib/repo', () => ({ get repo() { return h.repo; } }));
vi.mock('../../auth/AuthProvider', () => ({ useAuth: () => ({ householdId: 'h1' }) }));

const approved = () => {
  const w = JSON.parse(JSON.stringify(NEXT_WEEK));
  w.week.status = 'approved';
  return w;
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-10-16T19:30:00Z'));
  h.repo = fakeRepo();
  h.repo.getSettings.mockResolvedValue({ weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1 });
  h.repo.listStaples.mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); });
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
/** The Shop tab, on its tiles or opened on one tile's view. */
const shop = (view?: string) => render(
  <MemoryRouter initialEntries={[`/shop${view ? `?view=${encodeURIComponent(view)}` : ''}`]}><ShopList /></MemoryRouter>);

test("an approved week gives a Sainsbury's list and a top-up list with what each item is for", async () => {
  h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? approved() : { week: null, slots: [] }));
  const { unmount } = shop('sainsburys');
  const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
  const chicken = within(sunday).getByText(/1.2kg chicken breast or thigh/).closest('label')!;
  expect(chicken).toHaveTextContent('for Mon Almond-Crusted Honey Chilli Chicken');
  unmount();
  shop('topup');
  // Saturday's doner reheats well, so it's bought for Sunday's leftover lunch too: fresh, late in the week, so a top-up.
  expect(await screen.findByText(/1kg lamb mince/)).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Get by Saturday' })).toBeInTheDocument();
});

describe('the tiles', () => {
  beforeEach(() => {
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? approved() : { week: null, slots: [] }));
  });

  test("the Shop tab opens on tiles: Sainsbury's with where it's got to, the top-up list with its count, and + Add", async () => {
    h.repo.listQuick.mockResolvedValue([{ id: 'q1', household_id: 'h1', name: 'Milk', note: null, done: false, created_at: '2026-10-16T08:00:00Z' }]);
    shop();
    const sains = await screen.findByRole('button', { name: /^Sainsbury's/ });
    expect(sains).toHaveTextContent(/items · ready to send/);
    expect(screen.getByRole('button', { name: /^Top-up list/ })).toHaveTextContent(/Spar, Lidl/);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user().click(sains);
    expect(await screen.findByRole('region', { name: "Sainsbury's" })).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: '‹ Shop' }));
    await user().click(screen.getByRole('button', { name: /^\+ Add/ }));
    expect(screen.getByRole('textbox', { name: 'Add to the top-up list' })).toHaveFocus();
  });

  test("a fill under way shows its progress on the Sainsbury's tile; an order shows instead once it's confirmed", async () => {
    h.repo.getRuns.mockResolvedValue([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'filling', empty_first: true, requested_at: '2026-10-16T19:20:00Z', started_at: '2026-10-16T19:21:00Z', finished_at: null, summary: null,
      progress: { stage: 'adding', done: 12, total: 34, item: 'chicken thighs', at: '2026-10-16T19:29:30Z' } }]);
    const { unmount } = shop();
    const sains = await screen.findByRole('button', { name: /^Sainsbury's/ });
    expect(within(sains).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '35');
    expect(sains).toHaveTextContent('Adding 12 of 34 · chicken thighs');
    unmount();
    h.repo.listOrders.mockResolvedValue([{ id: 'o1', order_number: '1358318680', status: 'confirmed', slot: 'Monday 19 October, 10am to 11am', delivery_date: '2026-10-19',
      total: 99.26, item_count: 32, amend_until: null, items: [], substitutions: [], missing: [] }]);
    shop();
    expect(await screen.findByRole('button', { name: /^Sainsbury's/ })).toHaveTextContent('✓ Order confirmed · Monday 19 October, 10am to 11am');
  });

  test('the cupboard check comes first as its own tile while anything is left to check', async () => {
    h.repo.listStaples.mockResolvedValue([{ id: 'p-rice', ingredient_id: 'i8', name: 'Basmati rice', status: 'have' }]);
    shop();
    const first = await screen.findByRole('button', { name: /^Check the cupboard first/ });
    expect(first).toHaveTextContent('1 thing the menu needs that you might have');
    expect(screen.getByRole('button', { name: /^Sainsbury's/ })).toHaveTextContent('check the cupboard first');
    await user().click(first);
    expect(await screen.findByRole('region', { name: 'Check the cupboard' })).toBeInTheDocument();
  });

  test('the top-up list takes your own things, ticks them and clears the ticked ones', async () => {
    h.repo.addQuick.mockResolvedValue({ id: 'q2', household_id: 'h1', name: 'Bread', note: null, done: false, created_at: '2026-10-16T08:00:00Z' });
    shop('topup');
    await user().type(await screen.findByRole('textbox', { name: 'Add to the top-up list' }), 'Bread');
    await user().click(screen.getByRole('button', { name: 'Add' }));
    expect(h.repo.addQuick).toHaveBeenCalledWith('h1', 'Bread');
    const own = screen.getByRole('region', { name: 'Added by you' });
    await user().click(within(own).getByRole('checkbox', { name: 'Bread' }));
    expect(h.repo.setQuickDone).toHaveBeenCalledWith('q2', true);
    await user().click(screen.getByRole('button', { name: 'Clear ticked' }));
    expect(h.repo.clearQuickDone).toHaveBeenCalledWith('h1');
    expect(screen.queryByRole('region', { name: 'Added by you' })).not.toBeInTheDocument();
  });

  test('the top-up list is never sent to Sainsbury\'s', async () => {
    shop('topup');
    await screen.findByText(/1kg lamb mince/);
    expect(screen.queryByRole('button', { name: /Sainsbury's/ })).not.toBeInTheDocument();
  });
});

test('ticking an item saves it', async () => {
  h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? approved() : { week: null, slots: [] }));
  shop('sainsburys');
  await user().click(await screen.findByRole('checkbox', { name: /chicken breast or thigh/ }));
  expect(h.repo.setTick).toHaveBeenCalledWith('w-next', 'sun', 'chicken breast or thigh|g@1200', true);
  expect(screen.getByRole('checkbox', { name: /chicken breast or thigh/ })).toBeChecked();
});

test('a draft week asks you to approve it first', async () => {
  shop();
  expect(await screen.findByText("Approve next week's menu to make the list.")).toBeInTheDocument();
});

test('a ticked item un-ticks itself when its quantity changes, so nothing is under-bought', async () => {
  h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? approved() : { week: null, slots: [] }));
  // Ticked earlier when the list said 1kg; it now says 1.2kg (e.g. after guests were added).
  h.repo.getTicks.mockResolvedValue([
    { delivery: 'sun', item_key: 'chicken breast or thigh|g@1000', ticked: true },
    { delivery: 'tue', item_key: 'lamb mince|g@1000', ticked: true },
  ]);
  const { unmount } = shop('sainsburys');
  expect(await screen.findByRole('checkbox', { name: /chicken breast or thigh/ })).not.toBeChecked();
  unmount();
  shop('topup');
  expect(await screen.findByRole('checkbox', { name: /lamb mince/ })).toBeChecked();
});

describe("Ready for Sainsbury's", () => {
  beforeEach(() => {
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? approved() : { week: null, slots: [] }));
  });

  test("the Sainsbury's list can be marked ready, and then says it is waiting for Claude; there's only the one", async () => {
    shop('sainsburys');
    const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
    await user().click(within(sunday).getByRole('button', { name: "Ready for Sainsbury's" }));
    expect(h.repo.requestRun).toHaveBeenCalledWith('w-next', 'sun', true);
    expect(h.repo.requestRun).toHaveBeenCalledTimes(1);
    expect(await within(sunday).findByText(/Waiting for Claude. It starts in a few seconds while your Mac is on/)).toBeInTheDocument();
  });

  test('a finished run shows its summary', async () => {
    h.repo.getRuns.mockResolvedValue([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'done', requested_at: '2026-10-17T09:00:00Z', finished_at: '2026-10-17T09:20:00Z', summary: '24 items added; swaps: none' }]);
    shop('sainsburys');
    const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
    expect(within(sunday).getByText(/Basket filled/)).toBeInTheDocument();
    expect(within(sunday).getByText('24 items added; swaps: none')).toBeInTheDocument();
    expect(within(sunday).getByRole('button', { name: 'Fill again' })).toBeInTheDocument();
    expect(within(sunday).queryByRole('button', { name: "Ready for Sainsbury's" })).not.toBeInTheDocument();
  });

  test('every fill empties the trolley first, and says so', async () => {
    h.repo.getRuns.mockResolvedValue([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'done', requested_at: '2026-10-17T09:00:00Z', finished_at: '2026-10-17T09:20:00Z', summary: '24 items added' }]);
    h.repo.requestRun.mockResolvedValueOnce({ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'requested', empty_first: true, requested_at: '2026-10-17T10:00:00Z', finished_at: null, summary: null });
    shop('sainsburys');
    const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
    expect(within(sunday).getByText(/Claude empties your Sainsbury's trolley first/)).toBeInTheDocument();
    expect(within(sunday).queryByRole('button', { name: 'Empty and refill' })).not.toBeInTheDocument();
    await user().click(within(sunday).getByRole('button', { name: 'Fill again' }));
    expect(h.repo.requestRun).toHaveBeenCalledWith('w-next', 'sun', true);
    expect(await within(sunday).findByText(/Waiting for Claude to empty and refill your trolley/)).toBeInTheDocument();
  });

  test('an empty-and-refill under way says so', async () => {
    h.repo.getRuns.mockResolvedValue([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'filling', empty_first: true, requested_at: '2026-10-17T09:00:00Z', finished_at: null, summary: null }]);
    shop('sainsburys');
    const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
    expect(within(sunday).getByText(/Claude is emptying and refilling your trolley now/)).toBeInTheDocument();
  });

  test('a run being filled says so and offers no button', async () => {
    h.repo.getRuns.mockResolvedValue([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'filling', requested_at: '2026-10-17T09:00:00Z', finished_at: null, summary: null }]);
    shop('sainsburys');
    const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
    expect(within(sunday).getByText(/Claude is filling your basket now/)).toBeInTheDocument();
    expect(within(sunday).queryByRole('button', { name: /Sainsbury's|Fill again/ })).not.toBeInTheDocument();
  });

  test('a fill under way shows a progress bar with the item it is on', async () => {
    h.repo.getRuns.mockResolvedValue([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'filling', empty_first: true, requested_at: '2026-10-16T19:20:00Z', started_at: '2026-10-16T19:21:00Z', finished_at: null, summary: null,
      progress: { stage: 'adding', done: 12, total: 34, item: 'chicken thighs', at: '2026-10-16T19:29:30Z' } }]);
    shop('sainsburys');
    const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
    const bar = within(sunday).getByRole('progressbar', { name: 'Adding 12 of 34' });
    expect(bar).toHaveAttribute('aria-valuenow', '35');
    expect(within(sunday).getByText('chicken thighs')).toBeInTheDocument();
    expect(within(sunday).queryByRole('alert')).not.toBeInTheDocument();
  });

  test('a tap the Mac has not picked up after 2 minutes says to check the Mac', async () => {
    h.repo.getRuns.mockResolvedValue([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'requested', empty_first: true, requested_at: '2026-10-16T19:27:00Z', finished_at: null, summary: null }]);
    shop('sainsburys');
    const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
    expect(within(sunday).getByRole('alert')).toHaveTextContent("Your Mac hasn't picked this up. Check it's on and awake, with Chrome open.");
  });

  test('a fill with no progress for 5 minutes says the Mac may have gone to sleep', async () => {
    h.repo.getRuns.mockResolvedValue([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'filling', empty_first: true, requested_at: '2026-10-16T19:00:00Z', started_at: '2026-10-16T19:01:00Z', finished_at: null, summary: null,
      progress: { stage: 'adding', done: 3, total: 34, item: null, at: '2026-10-16T19:20:00Z' } }]);
    shop('sainsburys');
    const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
    expect(within(sunday).getByRole('alert')).toHaveTextContent('No progress for 5 minutes');
    await user().click(within(sunday).getByRole('button', { name: 'Start again' }));
    expect(h.repo.requestRun).toHaveBeenCalledWith('w-next', 'sun', true);
  });

  test('while a fill runs, the bar updates on its own, through to the finished basket', async () => {
    h.repo.getRuns.mockResolvedValueOnce([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'requested', empty_first: true, requested_at: '2026-10-16T19:29:50Z', finished_at: null, summary: null }]);
    h.repo.getRuns.mockResolvedValueOnce([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'filling', empty_first: true, requested_at: '2026-10-16T19:29:50Z', started_at: '2026-10-16T19:29:55Z', finished_at: null, summary: null,
      progress: { stage: 'emptying', done: null, total: null, item: null, at: '2026-10-16T19:29:58Z' } }]);
    h.repo.getRuns.mockResolvedValue([{ id: 'r1', plan_week_id: 'w-next', delivery: 'sun', status: 'done', empty_first: true, requested_at: '2026-10-16T19:29:50Z', finished_at: '2026-10-16T19:40:00Z', summary: 'Emptied 3 items, then 30 items added' }]);
    shop('sainsburys');
    const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
    expect(within(sunday).getByText(/Waiting for Claude to empty and refill/)).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await within(sunday).findByRole('progressbar', { name: 'Emptying your trolley…' })).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await within(sunday).findByText('Emptied 3 items, then 30 items added')).toBeInTheDocument();
    const calls = h.repo.getRuns.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.repo.getRuns.mock.calls.length).toBe(calls);
  });

  test('a confirmed order shows its slot, total and when it can be changed, and what was ordered on a tap', async () => {
    h.repo.listOrders.mockResolvedValue([{ id: 'o1', order_number: '1358318680', status: 'confirmed', slot: 'Monday 23 November, 10am to 11am', delivery_date: '2026-11-23',
      total: 99.26, item_count: 32, amend_until: '11pm Sunday, 22 November', items: [{ name: "Sainsbury's Basmati Rice 500g", qty: 1, price: 0.89 }], substitutions: [], missing: [] }]);
    shop('sainsburys');
    const order = await screen.findByRole('region', { name: "Sainsbury's order 1358318680" });
    expect(order).toHaveTextContent('✓ Order confirmed');
    expect(order).toHaveTextContent('Monday 23 November, 10am to 11am');
    expect(order).toHaveTextContent('32 items · £99.26 (estimate)');
    expect(order).toHaveTextContent('You can change it until 11pm Sunday, 22 November');
    expect(within(order).queryByText("Sainsbury's Basmati Rice 500g")).not.toBeInTheDocument();
    await user().click(within(order).getByRole('button', { name: 'See what was ordered' }));
    expect(within(order).getByText("Sainsbury's Basmati Rice 500g")).toBeInTheDocument();
    expect(within(order).getByText('£0.89')).toBeInTheDocument();
  });

  test('a picked order shows its swaps and anything missing up front', async () => {
    h.repo.listOrders.mockResolvedValue([{ id: 'o1', order_number: '1357811798', status: 'picked', slot: 'Monday 19th October, 9:30am to 10:30am', delivery_date: '2026-10-19',
      total: 95.56, item_count: null, amend_until: null, items: [],
      substitutions: [{ ordered: 'Bananas, SO Organic x6', substitute: 'Bananas Loose', qty: '0.89kg', price: 0.8 }], missing: [{ name: 'Spring onions' }] }]);
    shop('sainsburys');
    const order = await screen.findByRole('region', { name: "Sainsbury's order 1357811798" });
    expect(order).toHaveTextContent('✓ Picked: on its way');
    expect(order).toHaveTextContent('£95.56 paid');
    expect(order).toHaveTextContent('1 swap, 1 missing');
    expect(order).toHaveTextContent('Bananas, SO Organic x6 → Bananas Loose');
    expect(order).toHaveTextContent('Missing: Spring onions');
    expect(order).not.toHaveTextContent('You can change it');
  });

  test("once the Sainsbury's delivery is ordered, the order shows first, and what's going in is a tap away", async () => {
    // Week of 19 Oct: a Monday 19 Oct delivery is the first shop (Sainsbury's moved it from Sunday).
    h.repo.listOrders.mockResolvedValue([{ id: 'o1', order_number: '1358318680', status: 'confirmed', slot: 'Monday 19 October, 10am to 11am', delivery_date: '2026-10-19',
      total: 99.26, item_count: 32, amend_until: null, items: [], substitutions: [], missing: [] }]);
    shop('sainsburys');
    expect(await screen.findByRole('region', { name: "Sainsbury's order 1358318680" })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: "What's going in" })).not.toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: "What's going in" }));
    expect(screen.getByRole('region', { name: "What's going in" })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: "Sainsbury's order 1358318680" })).not.toBeInTheDocument();
  });

  test('a cancelled order gives the list back', async () => {
    h.repo.listOrders.mockResolvedValue([{ id: 'o1', order_number: '1358318680', status: 'cancelled', slot: null, delivery_date: '2026-10-18',
      total: null, item_count: null, amend_until: null, items: [], substitutions: [], missing: [] }]);
    shop('sainsburys');
    expect(await screen.findByRole('region', { name: "What's going in" })).toBeInTheDocument();
  });

  test('the list folds away to its heading and count, and opens again', async () => {
    shop('sainsburys');
    const tuesday = await screen.findByRole('region', { name: "What's going in" });
    const toggle = within(tuesday).getByRole('button', { name: /What's going in/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user().click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(tuesday).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(tuesday).getByText(/to get/)).toBeInTheDocument();
    await user().click(toggle);
    expect(within(tuesday).getAllByRole('checkbox').length).toBeGreaterThan(0);
  });

  test('with no orders recorded, there is no order card', async () => {
    shop('sainsburys');
    await screen.findByRole('region', { name: "What's going in" });
    expect(screen.queryByRole('region', { name: /Sainsbury's order/ })).not.toBeInTheDocument();
  });

  test('an item with a saved Sainsbury’s product shows it', async () => {
    h.repo.listProducts.mockResolvedValue([{ household_id: 'h1', item_key: 'chicken breast or thigh|g', product_name: "Sainsbury's British Chicken Breast Fillets 640g", product_url: null, pack_size: 640, pack_unit: 'g', price: 5.5, pinned: false }]);
    shop('sainsburys');
    const chicken = (await screen.findByText(/1.2kg chicken breast or thigh/)).closest('label')!;
    expect(chicken).toHaveTextContent("Sainsbury's British Chicken Breast Fillets 640g × 2");
  });
});

describe('Check the freezer first', () => {
  const sauce = { name: 'Honey chilli sauce', group: 'The meat', steps: [], makes: 4, freezer_days: 90 };
  const frozenWeek = () => {
    const w = approved();
    w.slots = w.slots.map((s: MealSlot) => (s.slot === 'dinner' && s.date === '2026-10-19' ? { ...s, batch: 'frozen' } : s));
    return w;
  };
  const item = (id: string, portions: number, use_by: string) => ({ id, household_id: 'h1', recipe_id: 'r-honey', name: 'Honey chilli sauce', portions, location: 'freezer' as const, made_on: '2026-09-01', use_by });
  beforeEach(() => {
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? frozenWeek() : { week: null, slots: [] }));
    h.repo.getRecipe.mockImplementation(async (id: string) => (id === 'r-honey' ? { ...HONEY, batch: sauce } : ({ 'r-doner': DONER } as Record<string, RecipeDetail>)[id] ?? null));
    h.repo.listPrepared.mockResolvedValue([item('late', 2, '2026-12-30'), item('soon', 1, '2026-11-01'), item('old', 3, '2026-10-01')]);
  });

  test('asks about each frozen dinner and holds the Sainsbury\'s button until answered', async () => {
    const { unmount } = shop('sainsburys');
    expect(await screen.findByRole('button', { name: "Ready for Sainsbury's" })).toBeDisabled();
    expect(screen.queryByText(/chicken breast or thigh/)).not.toBeInTheDocument();
    unmount();
    shop();
    await user().click(await screen.findByRole('button', { name: /^Check the freezer first/ }));
    const check = await screen.findByRole('region', { name: 'Check the freezer first' });
    expect(check).toHaveTextContent('Honey chilli sauce · for Mon');
    expect(screen.queryByRole('button', { name: /on to Sainsbury's/ })).not.toBeInTheDocument();
  });

  test("It's there takes the portion with the soonest in-date use-by, and frees the way to Sainsbury's", async () => {
    shop('cupboard');
    const check = await screen.findByRole('region', { name: 'Check the freezer first' });
    await user().click(within(check).getByRole('button', { name: "It's there" }));
    expect(h.repo.setPreparedPortions).toHaveBeenCalledWith('soon', 0);
    expect(h.repo.saveSlots.mock.calls.at(-1)![0][0]).toMatchObject({ date: '2026-10-19', slot: 'dinner', batch: 'frozen_ok' });
    expect(screen.queryByRole('region', { name: 'Check the freezer first' })).not.toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: "All checked: on to Sainsbury's" }));
    expect(await screen.findByRole('button', { name: "Ready for Sainsbury's" })).toBeEnabled();
  });

  test('Not there puts the ingredients back on the list and clears that freezer entry', async () => {
    shop('cupboard');
    const check = await screen.findByRole('region', { name: 'Check the freezer first' });
    await user().click(within(check).getByRole('button', { name: 'Not there' }));
    expect(h.repo.saveSlots.mock.calls.at(-1)![0][0]).toMatchObject({ date: '2026-10-19', slot: 'dinner', batch: null });
    for (const id of ['late', 'soon', 'old']) expect(h.repo.setPreparedPortions).toHaveBeenCalledWith(id, 0);
    await user().click(await screen.findByRole('button', { name: "All checked: on to Sainsbury's" }));
    expect(await screen.findByText(/chicken breast or thigh/)).toBeInTheDocument();
  });
});

describe('freezer check, review fixes', () => {
  const sauce = { name: 'Honey chilli sauce', group: 'The meat', steps: [], makes: 4, freezer_days: 90 };
  const twoFrozen = () => {
    const w = approved();
    w.slots = w.slots.map((s: MealSlot) => (s.slot === 'dinner' && (s.date === '2026-10-19' || s.date === '2026-10-22') ? { ...s, recipe_id: 'r-honey', batch: 'frozen' } : s));
    return w;
  };
  beforeEach(() => {
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? twoFrozen() : { week: null, slots: [] }));
    h.repo.getRecipe.mockImplementation(async (id: string) => (id === 'r-honey' ? { ...HONEY, batch: sauce } : ({ 'r-doner': DONER } as Record<string, RecipeDetail>)[id] ?? null));
    h.repo.listPrepared.mockResolvedValue([{ id: 'p', household_id: 'h1', recipe_id: 'r-honey', name: 'Honey chilli sauce', portions: 2, location: 'freezer' as const, made_on: '2026-10-01', use_by: '2026-12-30' }]);
  });

  test("two It's there answers take two portions, and both dinners stay answered", async () => {
    shop('cupboard');
    const check = await screen.findByRole('region', { name: 'Check the freezer first' });
    await user().click(within(check).getAllByRole('button', { name: "It's there" })[0]);
    await user().click(within(screen.getByRole('region', { name: 'Check the freezer first' })).getByRole('button', { name: "It's there" }));
    expect(h.repo.setPreparedPortions.mock.calls).toEqual([['p', 1], ['p', 0]]);
    expect(screen.queryByRole('region', { name: 'Check the freezer first' })).not.toBeInTheDocument();
  });

  test('if taking the portion fails, the dinner is not marked checked', async () => {
    h.repo.setPreparedPortions.mockRejectedValueOnce(new Error('offline'));
    shop('cupboard');
    const check = await screen.findByRole('region', { name: 'Check the freezer first' });
    await user().click(within(check).getAllByRole('button', { name: "It's there" })[0]);
    expect(h.repo.saveSlots).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

test("a roast dinner's sides are on the list too", async () => {
  const roastWeek = () => {
    const w = approved();
    w.slots = w.slots.map((s: MealSlot) => (s.slot === 'dinner' && s.date === '2026-10-25'
      ? { ...s, mode: 'cook', recipe_id: 'r-doner', portions: 6, roast: { main: 'beef', sides: ['goose-fat-roasties'], people: 6, serve: '13:30' } } : s));
    return w;
  };
  const roasties = { ...HONEY, id: 'r-roasties', slug: 'goose-fat-roasties', title: 'Goose-Fat Roasties', kind: 'component' as const, base_portions: 6,
    ingredients: [{ position: 1, group_name: null, name: 'roasting potatoes', qty: 1400, unit: 'g', note: null, qty_approx: false }], steps: [] };
  h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? roastWeek() : { week: null, slots: [] }));
  h.repo.listRecipes.mockResolvedValue([roasties]);
  h.repo.getRecipe.mockImplementation(async (id: string) => (id === 'r-roasties' ? roasties : ({ 'r-doner': DONER, 'r-honey': HONEY } as Record<string, RecipeDetail>)[id] ?? null));
  // Fresh potatoes for Sunday's roast: late in the week, so they're a top-up.
  shop('topup');
  expect(await screen.findByText(/1\.4kg roasting potatoes/)).toBeInTheDocument();
});

describe('other shops', () => {
  const settings = (weeks: string[] = []) => ({
    weekday_dinner_max_min: 30, default_plan_days: 7, shops_per_week: 2 as const, delivery_slots: [], delivery_pass: false, use_nectar: false, adventure: 1,
    breakfasts: [], lunches: [], day_rules: [],
    other_shops: [
      { name: 'Fishmonger', buys: ['chicken breast'], day: 0, sometimes: false, weeks: [] },
      { name: 'Farm shop', buys: ['lamb mince'], day: null, sometimes: true, weeks },
    ],
  });
  beforeEach(() => {
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? approved() : { week: null, slots: [] }));
  });

  test("a shop with a day gets that day's things, off the Sainsbury's list", async () => {
    h.repo.getSettings.mockResolvedValue(settings());
    const { unmount } = shop();
    await user().click(await screen.findByRole('button', { name: /^Fishmonger/ }));
    expect(await screen.findByRole('heading', { name: 'Fishmonger' })).toBeInTheDocument();
    expect(screen.getByText(/chicken breast or thigh/)).toBeInTheDocument();
    unmount();
    shop('sainsburys');
    expect(within(await screen.findByRole('region', { name: "Sainsbury's" })).queryByText(/chicken breast or thigh/)).not.toBeInTheDocument();
  });

  test('a some-weeks shop has a switch: on, its things move off Sainsbury\'s', async () => {
    h.repo.getSettings.mockResolvedValue(settings());
    const { unmount } = shop('topup');
    expect(await screen.findByText(/lamb mince/)).toBeInTheDocument();
    unmount();
    shop();
    await user().click(await screen.findByRole('button', { name: /^Farm shop/ }));
    expect(screen.getByText('Nothing from here this week.')).toBeInTheDocument();
    await user().click(screen.getByRole('switch', { name: 'Going to the Farm shop this week' }));
    expect(h.repo.saveSettings).toHaveBeenCalledWith('h1', expect.objectContaining({ other_shops: expect.arrayContaining([expect.objectContaining({ name: 'Farm shop', weeks: ['2026-10-19'] })]) }));
    expect(await screen.findByText(/1kg lamb mince/)).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: '‹ Shop' }));
    await user().click(screen.getByRole('button', { name: /^Top-up list/ }));
    expect(screen.queryByText(/lamb mince/)).not.toBeInTheDocument();
  });
});

test("a snack make's ingredients are on the list for the day it's made", async () => {
  const w = approved();
  w.eats = [{ date: '2026-10-22', slot: 'snack_pm', member_id: 'm1', recipe_id: 'r-doner', qty: 6, make_date: '2026-10-21' }];
  h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? w : { week: null, slots: [] }));
  shop('sainsburys');
  const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
  expect(within(sunday).getByText(/for Wed snack: /)).toBeInTheDocument();
});

test('a delivery runs in walking order under headings, and ticked things move to the bottom', async () => {
  h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? approved() : { week: null, slots: [] }));
  shop('sainsburys');
  const sunday = await screen.findByRole('region', { name: "Sainsbury's" });
  const headings = within(sunday).getAllByRole('heading', { level: 3 }).map((x) => x.textContent);
  expect(headings[0]).toBe('Fruit, veg, meat & nuts');
  expect(headings).not.toContain('In the trolley');
  const first = within(sunday).getAllByRole('checkbox')[0];
  const name = first.getAttribute('aria-label')!;
  await user().click(first);
  const boxes = within(sunday).getAllByRole('checkbox');
  expect(boxes[boxes.length - 1]).toHaveAccessibleName(name);
  expect(boxes[boxes.length - 1]).toBeChecked();
  expect(within(sunday).getAllByRole('heading', { level: 3 }).map((x) => x.textContent).at(-1)).toBe('In the trolley');
});

describe('ticking a cupboard item restocks the cupboard', () => {
  beforeEach(() => {
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? approved() : { week: null, slots: [] }));
    h.repo.listStaples.mockResolvedValue([{ id: 'p-cumin', ingredient_id: 'i9', name: 'Cumin', status: 'low' }]);
  });

  test('ticking it marks it "have"; unticking puts it back to low', async () => {
    shop('sainsburys');
    const box = () => screen.getByRole('checkbox', { name: 'Cumin' });
    await user().click(await screen.findByRole('checkbox', { name: 'Cumin' }));
    await waitFor(() => expect(h.repo.setStaple).toHaveBeenCalledWith('p-cumin', 'have'));
    expect(box()).toBeChecked();
    await user().click(box());
    await waitFor(() => expect(h.repo.setStaple).toHaveBeenLastCalledWith('p-cumin', 'low'));
    expect(box()).not.toBeChecked();
  });

  test('ticking an ordinary item leaves the cupboard alone', async () => {
    shop('sainsburys');
    await user().click(await screen.findByRole('checkbox', { name: /chicken breast or thigh/ }));
    expect(h.repo.setStaple).not.toHaveBeenCalled();
  });

  test('if the cupboard can\'t be saved, the tick is undone and you are told', async () => {
    h.repo.setStaple.mockRejectedValueOnce(new Error('offline'));
    shop('sainsburys');
    await user().click(await screen.findByRole('checkbox', { name: 'Cumin' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Cumin' })).not.toBeChecked();
    expect(h.repo.setTick).toHaveBeenLastCalledWith('w-next', 'sun', 'staple|p-cumin', false);
  });
});

describe('Check the cupboard', () => {
  beforeEach(() => {
    h.repo.getWeek.mockImplementation(async (_h: string, ws: string) => (ws === '2026-10-19' ? approved() : { week: null, slots: [] }));
    h.repo.listStaples.mockResolvedValue([{ id: 'p-rice', ingredient_id: 'i8', name: 'Basmati rice', status: 'have' }]);
  });
  const rice = () => within(screen.getByRole('region', { name: 'Check the cupboard' })).getByRole('group', { name: 'Basmati rice' });

  test('lists what the week uses that the pantry says you have, with the amount and the dinner, off the list', async () => {
    shop('cupboard');
    const check = await screen.findByRole('region', { name: 'Check the cupboard' });
    expect(within(check).getByText('1 to check')).toBeInTheDocument();
    expect(rice()).toHaveTextContent('400g');
    expect(rice()).toHaveTextContent('for Mon Almond-Crusted Honey Chilli Chicken');
    expect(screen.queryByRole('checkbox', { name: /basmati rice/i })).not.toBeInTheDocument();
  });

  test('each one is guessed as there, from the pantry, and one tap confirms the rest; the pantry is left alone', async () => {
    h.repo.listStaples.mockResolvedValue([
      { id: 'p-rice', ingredient_id: 'i8', name: 'Basmati rice', status: 'have' },
      { id: 'p-chicken', ingredient_id: 'i7', name: 'Chicken breast or thigh', status: 'have' },
    ]);
    shop('cupboard');
    const check = await screen.findByRole('region', { name: 'Check the cupboard' });
    expect(rice()).toHaveTextContent('Pantry: got it');
    await user().click(within(rice()).getByRole('button', { name: 'Need it' }));
    await user().click(within(check).getByRole('button', { name: 'Confirm the rest are there (1)' }));
    expect(h.repo.setTick).toHaveBeenCalledWith('w-next', 'sun', 'cupboard-got|p-chicken', true);
    expect(h.repo.setTick).not.toHaveBeenCalledWith('w-next', 'sun', 'cupboard-got|p-rice', true);
    expect(within(check).getByRole('group', { name: 'Chicken breast or thigh' })).toHaveTextContent('✓ Got it');
    expect(rice()).toHaveTextContent('On the list');
    expect(within(check).getByText('All checked')).toBeInTheDocument();
    expect(within(check).queryByRole('button', { name: /Confirm the rest/ })).not.toBeInTheDocument();
    expect(h.repo.setStaple).not.toHaveBeenCalledWith('p-chicken', expect.anything());
  });

  test('the check folds away, and starts folded once everything has been checked', async () => {
    shop('cupboard');
    const check = await screen.findByRole('region', { name: 'Check the cupboard' });
    const toggle = within(check).getByRole('button', { name: /Check the cupboard/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user().click(toggle);
    expect(within(check).queryByRole('group', { name: 'Basmati rice' })).not.toBeInTheDocument();
    expect(within(check).getByText('1 to check')).toBeInTheDocument();
  });

  test('with everything already checked, the check starts folded', async () => {
    h.repo.getTicks.mockResolvedValue([{ delivery: 'sun', item_key: 'cupboard-got|p-rice', ticked: true }]);
    shop('cupboard');
    const check = await screen.findByRole('region', { name: 'Check the cupboard' });
    expect(within(check).getByRole('button', { name: /Check the cupboard/ })).toHaveAttribute('aria-expanded', 'false');
    expect(within(check).getByText('All checked')).toBeInTheDocument();
  });

  test("if confirming can't be saved, they go back to unchecked and you are told", async () => {
    h.repo.setTick.mockRejectedValueOnce(new Error('offline'));
    shop('cupboard');
    const check = await screen.findByRole('region', { name: 'Check the cupboard' });
    await user().click(within(check).getByRole('button', { name: 'Confirm the rest are there (1)' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(rice()).toHaveTextContent('Pantry: got it');
  });

  test('Need it marks it run out and puts it on the list; ticking it there restocks it, and it stays on the list', async () => {
    shop('cupboard');
    await screen.findByRole('region', { name: 'Check the cupboard' });
    await user().click(within(rice()).getByRole('button', { name: 'Need it' }));
    expect(h.repo.setTick).toHaveBeenCalledWith('w-next', 'sun', 'cupboard-need|p-rice', true);
    expect(h.repo.setStaple).toHaveBeenCalledWith('p-rice', 'out');
    expect(rice()).toHaveTextContent('On the list');
    await user().click(screen.getByRole('button', { name: "All checked: on to Sainsbury's" }));
    await user().click(await screen.findByRole('checkbox', { name: '400g basmati rice' }));
    await waitFor(() => expect(h.repo.setStaple).toHaveBeenLastCalledWith('p-rice', 'have'));
    expect(screen.getByRole('checkbox', { name: '400g basmati rice' })).toBeChecked();
  });

  test('answers are kept: a Need it from before keeps it on the list even once restocked', async () => {
    h.repo.getTicks.mockResolvedValue([{ delivery: 'sun', item_key: 'cupboard-need|p-rice', ticked: true }]);
    const { unmount } = shop('sainsburys');
    expect(await screen.findByRole('checkbox', { name: '400g basmati rice' })).toBeInTheDocument();
    unmount();
    shop('cupboard');
    await screen.findByRole('region', { name: 'Check the cupboard' });
    // Everything's been answered, so the check starts folded: open it to see the answer.
    await user().click(within(screen.getByRole('region', { name: 'Check the cupboard' })).getByRole('button', { name: /Check the cupboard/ }));
    expect(rice()).toHaveTextContent('On the list');
  });

  test('Undo after Need it puts it back in the pantry and off the list', async () => {
    shop('cupboard');
    await screen.findByRole('region', { name: 'Check the cupboard' });
    await user().click(within(rice()).getByRole('button', { name: 'Need it' }));
    await user().click(within(rice()).getByRole('button', { name: 'Undo' }));
    expect(h.repo.setTick).toHaveBeenLastCalledWith('w-next', 'sun', 'cupboard-need|p-rice', false);
    expect(h.repo.setStaple).toHaveBeenLastCalledWith('p-rice', 'have');
    expect(screen.queryByRole('checkbox', { name: /basmati rice/i })).not.toBeInTheDocument();
    expect(rice()).toHaveTextContent('Pantry: got it');
  });

  test("if an answer can't be saved, it is undone and you are told", async () => {
    h.repo.setStaple.mockRejectedValueOnce(new Error('offline'));
    shop('cupboard');
    await screen.findByRole('region', { name: 'Check the cupboard' });
    await user().click(within(rice()).getByRole('button', { name: 'Need it' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(within(rice()).getByRole('button', { name: 'Need it' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /basmati rice/i })).not.toBeInTheDocument();
  });
});

test("in ad-hoc, Shop is the ad-hoc shop and the Spar list; the week's shop isn't loaded", async () => {
  localStorage.setItem('adhoc-mode', '1');
  try {
    h.repo.getWeek.mockResolvedValue(approved());
    render(<ShopList />, { wrapper: MemoryRouter });
    expect(await screen.findByText('Add meals on the Plan tab, or add an item.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ad-hoc shopping' })).toBeInTheDocument();
    expect(h.repo.getWeek).not.toHaveBeenCalled();
  } finally { localStorage.removeItem('adhoc-mode'); }
});
