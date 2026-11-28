import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import ErrorBanner from '../../components/ErrorBanner';
import { formatQty } from '../../lib/recipes';
import { repo } from '../../lib/repo';
import { weekMakes } from '../../lib/weekEats';
import { buildShoppingList, pickShoppingWeek, tickKey, type CupboardCheck, type ShopItem } from '../../lib/shopping';
import { packsNeeded } from '../../lib/packs';
import { AISLES, aisle } from '../../lib/aisles';
import type { BasketRun, MealSlot, OtherShop, PreparedItem, Product, RecipeDetail, SainsburyOrder } from '../../lib/types';
import { switchClasses } from '../../lib/switchClasses';
import { parseBatch } from '../../lib/batch';
import { parseRoastChoice, roastPartSlugs } from '../../lib/roastModel';
import { SAVE_ERROR, useAsync } from '../settings/useAsync';
import { weekStarts } from '../week/useWeek';
import { orderCovers, runView } from '../../lib/basketProgress';
import { OrderCard } from './OrderCard';

/** How often the Shop tab checks on a fill that's under way. */
const POLL_MS = 5000;

type Delivery = 'sun' | 'tue';
export type Answer = 'got' | 'need' | null;
// Cupboard answers are kept with the week's ticks, under the Sunday list.
export const gotKey = (id: string) => `cupboard-got|${id}`;
export const needKey = (id: string) => `cupboard-need|${id}`;


/** The week's shopping: the freezer check, other shops, and each delivery's list with its tick-offs and Sainsbury's
 *  fill. The Shop tab shows it for the approved week; the sheet after Approve week shows it for `weekStart`, with
 *  one Send to Sainsbury's for every delivery (`inSheet`). */
export default function Shopping({ weekStart: wanted, inSheet = false, onDone }: { weekStart?: string; inSheet?: boolean; onDone?: () => void } = {}) {
  const { householdId } = useAuth();
  const hid = householdId!;
  const { data, error, loading, reload } = useAsync(async () => {
    const starts = weekStarts();
    const [next, current, staples, settings, basics, products, library] = await Promise.all([
      repo.getWeek(hid, wanted ?? starts.nextWeek), wanted ? Promise.resolve({ week: null, slots: [], snacks: [] }) : repo.getWeek(hid, starts.thisWeek),
      repo.listStaples(hid), repo.getSettings(hid), repo.listBasics(hid), repo.listProducts(hid), repo.listRecipes(hid),
    ]);
    // The sheet after Approve week asks for the week it has just approved.
    const chosen = wanted ? (next.week ? next : null) : pickShoppingWeek(next, current);
    const draft = !chosen && (next.week ?? current.week) ? true : false;
    if (!chosen) return { chosen: null, draft, ticks: new Map<string, boolean>(), runs: [] as BasketRun[], products: new Map<string, Product>(), build: null, freezer: [] as PreparedItem[] };
    // Everyone's snacks and meal partners, as the family's makes.
    const makes = (slots: MealSlot[]) => weekMakes({ week: chosen.week, slots, snacks: chosen.snacks }, settings, library);
    const ids = [...new Set([...chosen.slots, ...makes(chosen.slots)].filter((s) => (s.slot === 'dinner' || s.slot === 'lunch' || s.slot === 'snack') && s.mode === 'cook' && s.recipe_id).map((s) => s.recipe_id!))];
    // A roast also needs its sides, which are recipes of their own (found by slug).
    const sideSlugs = new Set(chosen.slots.flatMap((s) => { const r = parseRoastChoice(s.roast); return r ? roastPartSlugs(r) : []; }));
    for (const r of library) if (sideSlugs.has(r.slug) && !ids.includes(r.id)) ids.push(r.id);
    const details = (await Promise.all(ids.map((id) => repo.getRecipe(id)))).filter((r): r is RecipeDetail => !!r);
    const recipes = new Map(details.map((r) => [r.id, r]));
    const build = (slots: MealSlot[], shops: OtherShop[] = settings.other_shops ?? [], needed: Set<string> = new Set()) =>
      buildShoppingList([...slots, ...makes(slots)], recipes, staples, settings.shops_per_week, basics, { shops, weekStart: chosen.week!.week_start }, needed);
    const [tickRows, runs, freezer, orders] = await Promise.all([repo.getTicks(chosen.week!.id), repo.getRuns(chosen.week!.id), repo.listPrepared(hid).catch(() => [] as PreparedItem[]),
      repo.listOrders(chosen.week!.id).catch(() => [] as SainsburyOrder[])]);
    const ticks = new Map(tickRows.map((t) => [`${t.delivery}:${t.item_key}`, t.ticked]));
    return { chosen, draft, build, staples, recipes, settings, ticks, shops: settings.shops_per_week, runs, products: new Map(products.map((p) => [p.item_key, p])), freezer, orders };
  }, [hid]);
  const [ticked, setTicked] = useState<Map<string, boolean>>(new Map());
  const [banner, setBanner] = useState<string | null>(null);
  const [runs, setRuns] = useState<Record<string, BasketRun>>({});
  const runFor = (d: Delivery) => runs[d] ?? data?.runs.find((r) => r.delivery === d) ?? null;
  // While Claude is filling a trolley, check every few seconds so the progress bar moves on its own.
  const weekId = data?.chosen?.week?.id;
  const active = (['sun', 'tue'] as Delivery[]).some((d) => { const r = runFor(d); return r?.status === 'requested' || r?.status === 'filling'; });
  useEffect(() => {
    if (!weekId || !active) return;
    const t = setInterval(() => {
      repo.getRuns(weekId).then((rows) => setRuns((r) => ({ ...r, ...Object.fromEntries(rows.map((x) => [x.delivery, x])) }))).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(t);
  }, [weekId, active]);
  // The freezer check changes dinners' batch plans, and so the list: keep the changed slots and rebuild from them.
  const [slots, setSlots] = useState<MealSlot[] | null>(null);
  // The freezer as the check leaves it, so a second "It's there" takes the next portion, not the same one again.
  const [freezerNow, setFreezer] = useState<PreparedItem[] | null>(null);
  const freezer = freezerNow ?? data?.freezer ?? [];
  const weekSlots = slots ?? data?.chosen?.slots ?? [];
  // Other shops (the fishmonger, the farm shop), with this week's "going" switches as you change them.
  const [otherShops, setOtherShops] = useState<OtherShop[] | null>(null);
  const shopsNow = otherShops ?? data?.settings?.other_shops ?? [];
  // The cupboard check's answers ("Got it", "Need it"), as saved and as you change them.
  const [answers, setAnswers] = useState<Map<string, Answer>>(new Map());
  const answerOf = (id: string): Answer => (answers.has(id) ? answers.get(id)!
    : data?.ticks.get(`sun:${needKey(id)}`) ? 'need' : data?.ticks.get(`sun:${gotKey(id)}`) ? 'got' : null);
  const needed = new Set((data?.staples ?? []).map((s) => s.id).filter((id) => answerOf(id) === 'need'));
  const list = data?.build ? data.build(weekSlots, shopsNow, needed) : null;
  // Everything there is to check, the ones you need included (those are on the list instead).
  const checks = data?.build && needed.size ? data.build(weekSlots, shopsNow).check : list?.check ?? [];
  const weekStart = data?.chosen?.week?.week_start ?? '';

  /** "Got it" leaves the pantry as it is. "Need it" marks it run out, so it's bought, and ticking it restocks it. */
  async function answer(id: string, value: Answer) {
    const week = data?.chosen?.week;
    if (!week) return;
    const prev = answerOf(id);
    setAnswers((m) => new Map(m).set(id, value));
    setBanner(null);
    try {
      await repo.setTick(week.id, 'sun', value === 'got' ? gotKey(id) : value === 'need' ? needKey(id) : prev === 'got' ? gotKey(id) : needKey(id), value !== null);
      if (value !== null && prev !== null && prev !== value) await repo.setTick(week.id, 'sun', prev === 'got' ? gotKey(id) : needKey(id), false);
      if (value === 'need') await repo.setStaple(id, 'out');
      else if (prev === 'need') await repo.setStaple(id, 'have');
    } catch {
      setAnswers((m) => new Map(m).set(id, prev));
      await Promise.all([repo.setTick(week.id, 'sun', gotKey(id), prev === 'got'), repo.setTick(week.id, 'sun', needKey(id), prev === 'need')]).catch(() => {});
      setBanner(SAVE_ERROR);
    }
  }

  /** One tap for the ones you've looked over and left: they're there, as the pantry says. */
  async function confirmRest(ids: string[]) {
    const week = data?.chosen?.week;
    if (!week || !ids.length) return;
    setAnswers((m) => { const n = new Map(m); for (const id of ids) n.set(id, 'got'); return n; });
    setBanner(null);
    try {
      await Promise.all(ids.map((id) => repo.setTick(week.id, 'sun', gotKey(id), true)));
    } catch {
      setAnswers((m) => { const n = new Map(m); for (const id of ids) n.set(id, null); return n; });
      await Promise.all(ids.map((id) => repo.setTick(week.id, 'sun', gotKey(id), false))).catch(() => {});
      setBanner(SAVE_ERROR);
    }
  }

  async function goingThisWeek(shop: OtherShop) {
    if (!data?.settings) return;
    const going = shop.weeks.includes(weekStart);
    const next = shopsNow.map((s) => (s.name === shop.name ? { ...s, weeks: going ? s.weeks.filter((w) => w !== weekStart) : [...s.weeks, weekStart] } : s));
    const before = otherShops;
    setOtherShops(next);
    setBanner(null);
    try { await repo.saveSettings(hid, { ...data.settings, other_shops: next }); } catch { setOtherShops(before); setBanner(SAVE_ERROR); }
  }
  const unchecked = weekSlots.filter((s) => s.slot === 'dinner' && s.batch === 'frozen');

  /** "It's there": takes one portion (soonest in-date use-by first) and marks the dinner checked. "Not there": the
   *  dinner buys its batch ingredients again, and that recipe's freezer entries are cleared. */
  async function freezerAnswer(slot: MealSlot, there: boolean) {
    if (!data?.chosen) return;
    setBanner(null);
    const today = new Date().toISOString().slice(0, 10);
    const items = freezer.filter((i) => i.recipe_id === slot.recipe_id && i.location === 'freezer' && i.portions > 0);
    const inDate = items.filter((i) => !i.use_by || i.use_by >= today).sort((a, b) => (a.use_by ?? '9999').localeCompare(b.use_by ?? '9999'));
    const take = there ? inDate[0] : undefined;
    const updated: MealSlot = { ...slot, batch: take ? 'frozen_ok' : null };
    try {
      // Freezer first: if that fails the dinner stays unanswered, so nothing is checked without its portion taken.
      if (take) await repo.setPreparedPortions(take.id, take.portions - 1);
      else await Promise.all(items.map((i) => repo.setPreparedPortions(i.id, 0)));
      setFreezer((list) => (list ?? data.freezer ?? []).map((i) => (take ? (i.id === take.id ? { ...i, portions: i.portions - 1 } : i) : items.some((x) => x.id === i.id) ? { ...i, portions: 0 } : i)));
      await repo.saveSlots([updated]);
      setSlots((prev) => (prev ?? data.chosen!.slots).map((s) => (s.date === slot.date && s.slot === slot.slot ? updated : s)));
      if (there && !take) setBanner(`No ${parseBatch(data.recipes?.get(slot.recipe_id ?? '')?.batch)?.name.toLowerCase() ?? 'batch'} left in the freezer list, so its ingredients are back on the list.`);
    } catch {
      setBanner(SAVE_ERROR);
    }
  }


  /** Every fill empties the trolley first, so nothing from an earlier order is left in it. */
  async function ready(d: Delivery) {
    if (!data?.chosen?.week) return;
    setBanner(null);
    try {
      const run = await repo.requestRun(data.chosen.week.id, d, true);
      setRuns((r) => ({ ...r, [d]: run }));
    } catch {
      setBanner(SAVE_ERROR);
    }
  }

  const isTicked = (d: Delivery, item: ShopItem) => {
    const id = `${d}:${tickKey(item)}`;
    return ticked.get(id) ?? data?.ticks.get(id) ?? false;
  };

  async function toggle(d: Delivery, item: ShopItem) {
    if (!data?.chosen?.week) return;
    const id = `${d}:${tickKey(item)}`;
    const value = !isTicked(d, item);
    setTicked((m) => new Map(m).set(id, value));
    setBanner(null);
    try {
      await repo.setTick(data.chosen.week.id, d, tickKey(item), value);
      // A cupboard item in the trolley is back in the cupboard; untick it and it's low (or out) again.
      try {
        await Promise.all((item.staples ?? []).map((s) => repo.setStaple(s.id, value ? 'have' : s.status)));
      } catch (e) {
        await repo.setTick(data.chosen.week.id, d, tickKey(item), !value).catch(() => {});
        throw e;
      }
    } catch {
      setTicked((m) => new Map(m).set(id, !value));
      setBanner(SAVE_ERROR);
    }
  }

  // One Sainsbury's delivery: a second shop is the top-up list, never sent to Sainsbury's.
  const deliveries: Delivery[] = ['sun'];
  const sentBefore = deliveries.some((d) => { const r = runFor(d); return r?.status === 'done' || r?.status === 'failed'; });
  const sending = deliveries.some((d) => { const r = runFor(d); return r?.status === 'requested' || r?.status === 'filling'; });
  const [sent, setSent] = useState(false);
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<'list' | 'order' | null>(null);
  // Your own top-up things (the old Spar list), kept with the household, not the week.
  const { data: quick, setData: setQuick } = useAsync(() => repo.listQuick(hid).catch(() => []), [hid]);
  const [newItem, setNewItem] = useState('');
  async function sendAll() {
    if (!data?.chosen?.week) return;
    setBanner(null);
    try {
      const made = await Promise.all(deliveries.map((d) => repo.requestRun(data.chosen!.week!.id, d, true)));
      setRuns((r) => ({ ...r, ...Object.fromEntries(deliveries.map((d, i) => [d, made[i]])) }));
      setSent(true);
    } catch {
      setBanner(SAVE_ERROR);
    }
  }

  // An order Sainsbury's has confirmed takes the place of the delivery list it covers (its card shows what was ordered).
  const orders = inSheet ? [] : data?.orders ?? [];
  const weekOf = data?.chosen?.week?.week_start ?? '';
  const ordersFor = (d: Delivery) => orders.filter((o) => orderCovers(o, weekOf) === d);
  const loose = orders.filter((o) => orderCovers(o, weekOf) === null);

  // The Shop tab opens on tiles; each opens its own view (?view=…), so the phone's back gesture returns to the tiles.
  const view = inSheet ? null : params.get('view');
  const go = (v: string | null) => setParams(v ? { view: v } : {});

  const quickItems = quick ?? [];
  async function addQuick(e: React.FormEvent) {
    e.preventDefault();
    const clean = newItem.trim().slice(0, 80);
    if (!clean) return;
    setBanner(null);
    try { const item = await repo.addQuick(hid, clean); setQuick((l) => [...(l ?? []), item]); setNewItem(''); } catch { setBanner(SAVE_ERROR); }
  }
  async function tickQuick(id: string, done: boolean) {
    setQuick((l) => (l ?? []).map((i) => (i.id === id ? { ...i, done } : i)));
    try { await repo.setQuickDone(id, done); } catch { setQuick((l) => (l ?? []).map((i) => (i.id === id ? { ...i, done: !done } : i))); setBanner(SAVE_ERROR); }
  }
  async function clearTicked() {
    setBanner(null);
    try {
      await repo.clearQuickDone(hid);
      setQuick((l) => (l ?? []).filter((i) => !i.done));
    } catch { setBanner(SAVE_ERROR); }
  }

  const sunItems = list ? (data?.shops === 2 ? list.sun : [...list.sun, ...list.tue]) : [];
  const topUp = data?.shops === 2 && list ? list.tue : [];
  const toCheck = checks.filter((c) => answerOf(c.stapleId) === null).length;
  const topUpLeft = topUp.filter((i) => !isTicked('tue', i)).length + quickItems.filter((i) => !i.done).length;
  const sunOrders = ordersFor('sun');
  const sunRun = runFor('sun');
  const blocked = unchecked.length > 0;

  /** The Sainsbury's tile's one line: the order once there is one, else where the fill has got to, else the list. */
  function sainsburysLine(): { text: string; pct: number | null; warn: boolean } {
    const o = sunOrders[0];
    if (o) return { text: o.status === 'cancelled' ? 'Order cancelled' : `${o.status === 'picked' ? '✓ Picked: on its way' : '✓ Order confirmed'}${o.slot ? ` · ${o.slot}` : ''}`, pct: null, warn: o.status === 'cancelled' };
    if (sunRun?.status === 'requested' || sunRun?.status === 'filling') {
      const v = runView(sunRun, Date.now());
      return { text: v.warning ?? `${v.label}${v.item ? ` · ${v.item}` : ''}`, pct: sunRun.status === 'filling' ? v.pct ?? 0 : null, warn: !!v.warning };
    }
    if (sunRun?.status === 'done') return { text: "✓ In your trolley: check out on Sainsbury's", pct: null, warn: false };
    if (sunRun?.status === 'failed') return { text: "Didn't finish: tap to see why", pct: null, warn: true };
    if (blocked || toCheck) return { text: `${sunItems.length} items · check the cupboard first`, pct: null, warn: false };
    return { text: `${sunItems.length} items · ready to send`, pct: null, warn: false };
  }

  const back = (title: string, sub?: string) => (
    <div className="grid gap-1">
      <button type="button" onClick={() => go(null)} className="justify-self-start min-h-11 font-semibold text-accent">‹ Shop</button>
      <h2 className="m-0 text-2xl font-bold">{title}</h2>
      {sub && <p className="m-0 text-sm text-muted">{sub}</p>}
    </div>
  );
  const tile = 'grid min-h-[140px] content-start gap-1 rounded-[20px] bg-surface p-4 text-left shadow-sm';

  const freezerCheck = unchecked.length > 0 && (
    <section aria-label="Check the freezer first" className="grid gap-2 rounded-2xl border border-yolk bg-yolk-soft p-4">
      <h2 className="m-0 text-lg font-bold">Check the freezer first</h2>
      <p className="m-0 text-sm">These dinners use a batch from the freezer, so their ingredients aren't on the list. Is each one really there?</p>
      {unchecked.map((s) => {
        const r = data?.recipes?.get(s.recipe_id ?? '');
        const name = parseBatch(r?.batch)?.name ?? r?.title ?? 'A batch';
        const day = new Date(`${s.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
        return (
          <div key={s.date} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface px-3 py-2">
            <span className="font-semibold">{name} · for {day}</span>
            <span className="flex gap-2">
              <button type="button" className="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-accent-ink" onClick={() => void freezerAnswer(s, true)}>It's there</button>
              <button type="button" className="rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-semibold" onClick={() => void freezerAnswer(s, false)}>Not there</button>
            </span>
          </div>
        );
      })}
    </section>
  );
  const cupboard = checks.length > 0 && <CupboardCheckList checks={checks} answerOf={answerOf} onAnswer={(id, v) => void answer(id, v)} onConfirmRest={(ids) => void confirmRest(ids)} />;
  const otherShopList = (o: { name: string; day: number | null; items: ShopItem[] }) => (
    <ul className="m-0 list-none divide-y divide-line rounded-2xl border border-line bg-surface p-0">
      {o.items.map((item) => (
        <li key={item.key} className="px-4 py-2.5"><b>{formatQty(item.qty, item.unit, item.approx)} {item.name}</b> <span className="text-sm text-muted">for {item.forMeals.join(', ')}</span></li>
      ))}
    </ul>
  );
  const goingSwitch = (shop: OtherShop) => {
    const on = shop.weeks.includes(weekStart);
    return (
      <div key={shop.name} className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-2.5 text-sm">
        <span>Going to the {shop.name} this week? <span className="text-muted">({shop.buys.join(', ')})</span></span>
        <button type="button" role="switch" aria-checked={on} aria-label={`Going to the ${shop.name} this week`} onClick={() => void goingThisWeek(shop)} className={switchClasses(on)}>
          <span className={`inline-block h-5 w-5 rounded-full bg-surface shadow transition-transform ${on ? 'translate-x-5' : 'translate-x-0.5'}`} />
        </button>
      </div>
    );
  };
  const dayName = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  const status = (
    <>
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {banner && <ErrorBanner message={banner} />}
      {loading && !error && <p className="text-muted">Loading…</p>}
    </>
  );

  // The sheet after Approve week: the checks, the Sainsbury's list and one Send.
  if (inSheet) {
    return (
      <>
        {status}
        {!loading && data && !data.chosen && <p className="m-0 font-semibold">Approve next week's menu to make the list.</p>}
        {freezerCheck}
        {cupboard}
        {list && <Section d="sun" title="Sainsbury's" items={sunItems} isTicked={isTicked} toggle={toggle} run={sunRun} onReady={ready} products={data!.products} blocked={blocked} showRun={false} />}
        {list && (
          <div className="sticky bottom-0 grid gap-2 bg-bg pt-2">
            {sent || sending ? (
              <>
                <p role="status" className="m-0 rounded-xl bg-evening-soft px-3 py-2 text-sm">Sent. Claude starts filling your trolley in a few seconds while your Mac is on.</p>
                <button type="button" onClick={onDone} className="min-h-12 rounded-2xl bg-accent font-bold text-accent-ink">Done</button>
              </>
            ) : (
              <>
                <button type="button" disabled={blocked} onClick={() => void sendAll()} className="min-h-12 rounded-2xl bg-accent font-bold text-accent-ink disabled:opacity-50">
                  {sentBefore ? "Send to Sainsbury's again" : "Send to Sainsbury's"}
                </button>
                {blocked && <p className="m-0 text-center text-sm text-muted">Check the freezer first.</p>}
                <button type="button" onClick={onDone} className="min-h-11 font-semibold text-accent">Not now</button>
              </>
            )}
          </div>
        )}
      </>
    );
  }

  if (view === 'sainsburys') {
    const showOrder = sunOrders.length > 0 && tab !== 'list';
    return (
      <>
        {back("Sainsbury's", `${sunItems.length} items for the week`)}
        {status}
        <section aria-label="Sainsbury's" className="grid gap-3">
        {loose.map((o) => <OrderCard key={o.id} order={o} />)}
        {list && <RunStatus run={sunRun} onReady={() => void ready('sun')} blocked={blocked || toCheck > 0} />}
        {sunOrders.length > 0 && (
          <div role="group" aria-label="Show" className="flex gap-2">
            <button type="button" aria-pressed={!showOrder} onClick={() => setTab('list')} className={`min-h-10 flex-1 rounded-full font-semibold ${!showOrder ? 'bg-ink text-bg' : 'border border-line bg-surface'}`}>What's going in</button>
            <button type="button" aria-pressed={showOrder} onClick={() => setTab('order')} className={`min-h-10 flex-1 rounded-full font-semibold ${showOrder ? 'bg-ink text-bg' : 'border border-line bg-surface'}`}>The order</button>
          </div>
        )}
        {showOrder ? sunOrders.map((o) => <OrderCard key={o.id} order={o} />)
          : list && <Section d="sun" title="What's going in" items={sunItems} isTicked={isTicked} toggle={toggle} run={sunRun} onReady={ready} products={data!.products} blocked={blocked} showRun={false} />}
        </section>
      </>
    );
  }

  if (view === 'topup') {
    // Fresh things for later in the week, by the day they're needed, then anything you've added.
    const byDay = new Map<string, ShopItem[]>();
    for (const i of [...topUp].sort((a, b) => (a.neededBy || '9').localeCompare(b.neededBy || '9'))) {
      const label = i.neededBy ? `Get by ${dayName[(new Date(`${i.neededBy}T00:00:00Z`).getUTCDay() + 6) % 7]}` : 'This week';
      byDay.set(label, [...(byDay.get(label) ?? []), i]);
    }
    return (
      <>
        {back('Top-up list', "Fresh things for later in the week, plus anything you add. Spar, Lidl, wherever's handy.")}
        {status}
        <form className="flex gap-2" onSubmit={(e) => void addQuick(e)}>
          <input aria-label="Add to the top-up list" placeholder="Add something, e.g. milk" maxLength={200} autoFocus={params.get('add') === '1'}
            className="min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 py-2.5" value={newItem} onChange={(e) => setNewItem(e.target.value)} />
          <button type="submit" disabled={!newItem.trim()} className="rounded-xl bg-accent px-4 py-2.5 font-semibold text-accent-ink disabled:opacity-60">Add</button>
        </form>
        {[...byDay].map(([label, items]) => (
          <section key={label} aria-label={label} className="grid gap-1">
            <h3 className="m-0 mt-1 text-sm font-semibold text-muted">{label}</h3>
            <ul className="m-0 list-none divide-y divide-line rounded-2xl border border-line bg-surface p-0">
              {items.map((item) => {
                const done = isTicked('tue', item);
                const amount = formatQty(item.qty, item.unit, item.approx);
                return (
                  <li key={item.key}>
                    <label className="flex cursor-pointer items-start gap-3 px-4 py-2.5">
                      <input type="checkbox" className="mt-1 h-5 w-5 accent-[var(--accent)]" checked={done} onChange={() => void toggle('tue', item)} aria-label={`${amount} ${item.name}`.trim()} />
                      <span className="min-w-0">
                        <span className={`block font-semibold ${done ? 'text-muted line-through' : ''}`}>{amount ? `${amount} ${item.name}` : item.name}</span>
                        {item.forMeals.length > 0 && <span className="block text-[12.5px] text-muted">for {item.forMeals.join(', ')}</span>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {quickItems.length > 0 && (
          <section aria-label="Added by you" className="grid gap-1">
            <h3 className="m-0 mt-1 text-sm font-semibold text-muted">Added by you</h3>
            <ul className="m-0 list-none divide-y divide-line rounded-2xl border border-line bg-surface p-0">
              {quickItems.map((i) => (
                <li key={i.id}>
                  <label className="flex cursor-pointer items-start gap-3 px-4 py-2.5">
                    <input type="checkbox" className="mt-1 h-5 w-5 accent-[var(--accent)]" checked={i.done} aria-label={i.name} onChange={(e) => void tickQuick(i.id, e.target.checked)} />
                    <span className="min-w-0">
                      <span className={`block font-semibold ${i.done ? 'text-muted line-through' : ''}`}>{i.name}</span>
                      {i.note && <span className="block text-[12.5px] text-muted">{i.note}</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        )}
        {quickItems.some((i) => i.done) && <button type="button" onClick={() => void clearTicked()} className="justify-self-start min-h-11 font-semibold text-accent">Clear ticked</button>}
        {!topUp.length && !quickItems.length && <p className="m-0 text-muted">Nothing on it yet.</p>}
      </>
    );
  }

  if (view === 'cupboard') {
    return (
      <>
        {back('Check the cupboard', "The menu uses these and the pantry says you have them. Anything you need goes on Sainsbury's.")}
        {status}
        {freezerCheck}
        {cupboard}
        {!blocked && !toCheck && list && (
          <button type="button" onClick={() => go('sainsburys')} className="min-h-12 rounded-2xl bg-accent font-bold text-accent-ink">All checked: on to Sainsbury's</button>
        )}
      </>
    );
  }

  const shopView = view?.startsWith('shop:') ? view.slice(5) : null;
  if (shopView) {
    const o = list?.others.find((x) => x.name === shopView);
    const some = shopsNow.find((s) => s.name === shopView && s.sometimes);
    return (
      <>
        {back(shopView, o?.day !== null && o?.day !== undefined ? dayName[o.day] : undefined)}
        {status}
        {some && goingSwitch(some)}
        {o ? otherShopList(o) : <p className="m-0 text-muted">Nothing from here this week.</p>}
      </>
    );
  }

  // The tiles.
  const line = sainsburysLine();
  return (
    <>
      {status}
      {!loading && data && !data.chosen && (
        <div className="rounded-2xl border border-dashed border-line p-6">
          <p className="m-0 font-semibold">{data.draft ? "Approve next week's menu to make the list." : 'No menu yet. Your first menu arrives Friday at 7pm.'}</p>
        </div>
      )}
      {(blocked || toCheck > 0) && (
        <button type="button" onClick={() => go('cupboard')} className="flex items-center justify-between gap-3 rounded-[18px] border border-yolk bg-yolk-soft px-4 py-3.5 text-left">
          <span className="grid gap-0.5">
            <b>{blocked ? 'Check the freezer first' : 'Check the cupboard first'}</b>
            <span className="text-[13px]">{blocked ? 'A dinner uses a batch from the freezer' : `${toCheck} thing${toCheck === 1 ? '' : 's'} the menu needs that you might have`}</span>
          </span>
          <span className="font-display text-2xl font-extrabold">{blocked ? unchecked.length : toCheck}</span>
        </button>
      )}
      {list && (
        <button type="button" onClick={() => go('sainsburys')} className="grid gap-2 rounded-[22px] bg-accent p-[18px] text-left text-accent-ink">
          <span className="flex items-baseline justify-between"><span className="font-display text-[22px] font-extrabold">Sainsbury's</span><span className="text-[13px] opacity-90">Delivery</span></span>
          {line.pct !== null && (
            <span role="progressbar" aria-label="Filling your trolley" aria-valuemin={0} aria-valuemax={100} aria-valuenow={line.pct} className="block h-2 overflow-hidden rounded-full bg-accent-ink/25">
              <span className="block h-2 bg-accent-ink" style={{ width: `${Math.max(line.pct, 3)}%` }} />
            </span>
          )}
          <span className={`text-[15px] ${line.warn ? 'font-semibold' : ''}`}>{line.text}</span>
        </button>
      )}
      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={() => go('topup')} className={tile}>
          <span className="font-display text-[19px] font-extrabold text-teal">Top-up list</span>
          <span className="text-[13px] text-muted">Spar, Lidl, wherever's handy</span>
          <span className="mt-auto font-display text-3xl font-extrabold">{topUpLeft}</span>
          <span className="text-[13px] text-muted">to get</span>
        </button>
        {list?.others.map((o) => (
          <button key={o.name} type="button" onClick={() => go(`shop:${o.name}`)} className={tile}>
            <span className="font-display text-[19px] font-extrabold text-evening">{o.name}</span>
            {o.day !== null && <span className="text-[13px] text-muted">{dayName[o.day]}</span>}
            <span className="mt-auto font-display text-3xl font-extrabold">{o.items.length}</span>
            <span className="text-[13px] text-muted">to get</span>
          </button>
        ))}
        {list && shopsNow.filter((s) => s.sometimes && !s.weeks.includes(weekStart)).map((s) => (
          <button key={s.name} type="button" onClick={() => go(`shop:${s.name}`)} className={tile}>
            <span className="font-display text-[19px] font-extrabold text-evening">{s.name}</span>
            <span className="text-[13px] text-muted">Going this week?</span>
          </button>
        ))}
        {checks.length > 0 && (
          <button type="button" onClick={() => go('cupboard')} className={tile}>
            <span className="font-display text-[19px] font-extrabold text-yolk">Cupboard</span>
            <span className="text-[13px] text-muted">What the menu needs that you keep in</span>
            <span className="mt-auto text-sm font-bold">{toCheck ? `${toCheck} to check` : '✓ All checked'}</span>
          </button>
        )}
        <button type="button" onClick={() => setParams({ view: 'topup', add: '1' })} className="grid min-h-[140px] content-start gap-1 rounded-[20px] border-2 border-dashed border-line p-4 text-left">
          <span className="font-display text-[19px] font-extrabold text-accent">+ Add</span>
          <span className="text-[13px] text-muted">Ran out of something? It goes on the top-up list</span>
        </button>
      </div>
      {list && <p className="m-0 text-sm text-muted">Made from the approved menu and your weekly basics. Tap a tile to open it.</p>}
    </>
  );
}

/** What the week uses that the pantry says you have, each guessed as there: look it over, tap Need it on what's
 *  missing, then one tap confirms the rest. */
export function CupboardCheckList({ checks, answerOf, onAnswer, onConfirmRest }: {
  checks: CupboardCheck[]; answerOf: (id: string) => Answer; onAnswer: (id: string, value: Answer) => void; onConfirmRest: (ids: string[]) => void;
}) {
  const rest = checks.filter((c) => answerOf(c.stapleId) === null).map((c) => c.stapleId);
  const left = rest.length;
  const sorted = [...checks].sort((a, b) => Number(answerOf(a.stapleId) !== null) - Number(answerOf(b.stapleId) !== null) || a.neededBy.localeCompare(b.neededBy));
  // Open while there's something to check; already all checked, it starts folded.
  const [open, setOpen] = useState(() => left > 0);
  return (
    <section aria-label="Check the cupboard" className="grid gap-2">
      <FoldHeading title="Check the cupboard" open={open} onToggle={() => setOpen(!open)} aside={left ? `${left} to check` : 'All checked'} />
      {open && <>
      <p className="m-0 text-sm text-muted">The pantry says you have these. Look them over, tap Need it on anything missing or short, then confirm the rest.</p>
      <ul className="m-0 list-none divide-y divide-line rounded-2xl border border-line bg-surface p-0">
        {sorted.map((c) => {
          const a = answerOf(c.stapleId);
          const amount = c.amounts.map((x) => formatQty(x.qty, x.unit, x.approx)).filter(Boolean).join(' + ');
          return (
            <li key={c.stapleId} role="group" aria-label={c.name} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className={`block font-semibold ${a ? 'text-muted' : ''}`}>{amount ? `${amount} ${c.name.toLowerCase()}` : c.name}</span>
                <span className="block text-[12.5px] text-muted">for {c.forMeals.join(', ')}</span>
                {a === null && <span className="block text-[12.5px] text-accent">Pantry: got it</span>}
              </span>
              {a === null ? (
                <span className="flex shrink-0 items-center">
                  <button type="button" onClick={() => onAnswer(c.stapleId, 'need')} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-semibold">Need it</button>
                </span>
              ) : (
                <span className="flex shrink-0 items-center gap-3 text-sm">
                  <span className={a === 'got' ? 'text-accent' : 'font-semibold'}>{a === 'got' ? '✓ Got it' : 'On the list'}</span>
                  <button type="button" onClick={() => onAnswer(c.stapleId, null)} className="font-semibold text-muted underline">Undo</button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {left > 0 && (
        <button type="button" onClick={() => onConfirmRest(rest)} className="min-h-11 rounded-2xl bg-accent font-bold text-accent-ink">
          Confirm the rest are there ({left})
        </button>
      )}
      </>}
    </section>
  );
}

/** A section heading that folds the section away; the count beside it stays in view. */
function FoldHeading({ title, open, onToggle, aside }: { title: string; open: boolean; onToggle: () => void; aside: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="m-0 text-xl font-bold">
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex items-baseline gap-2 text-left">
          {title}<span aria-hidden="true" className="text-base text-muted">{open ? '▾' : '▸'}</span>
        </button>
      </h2>
      <span className="text-sm text-muted">{aside}</span>
    </div>
  );
}

function RunStatus({ run, onReady, blocked = false }: { run: BasketRun | null; onReady: () => void; blocked?: boolean }) {
  if (run?.status === 'requested') {
    const v = runView(run, Date.now());
    return <div className="grid gap-2 rounded-xl bg-evening-soft px-3 py-2 text-sm">
      <p className="m-0">{run.empty_first ? 'Waiting for Claude to empty and refill your trolley.' : 'Waiting for Claude.'} It starts in a few seconds while your Mac is on.</p>
      {v.warning && <p role="alert" className="m-0 font-semibold text-warn">{v.warning}</p>}
    </div>;
  }
  if (run?.status === 'filling') {
    const v = runView(run, Date.now());
    return <div className="grid gap-2 rounded-xl bg-evening-soft px-3 py-2 text-sm">
      <p className="m-0 font-semibold">{run.empty_first ? 'Claude is emptying and refilling your trolley now…' : 'Claude is filling your basket now…'}</p>
      <div role="progressbar" aria-label={v.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v.pct ?? undefined}
        className="h-2 overflow-hidden rounded-full bg-surface">
        <div className={`h-full rounded-full bg-accent transition-[width] duration-500 ${v.pct === null ? 'w-1/3 animate-pulse' : ''}`}
          style={v.pct === null ? undefined : { width: `${Math.max(v.pct, 3)}%` }} />
      </div>
      <p className="m-0 flex justify-between gap-2 text-xs text-muted"><span>{v.label}</span>{v.item && <span className="truncate">{v.item}</span>}</p>
      {v.warning && <p role="alert" className="m-0 font-semibold text-warn">{v.warning}</p>}
      {v.warning && <button type="button" onClick={() => onReady()} className="justify-self-start rounded-lg bg-accent px-3 py-1.5 font-semibold text-accent-ink">Start again</button>}
    </div>;
  }
  const filledBefore = run?.status === 'done' || run?.status === 'failed';
  return (
    <div className="grid gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {run?.status === 'done' && <><b className="text-accent">✓ Basket filled.</b> <span>{run.summary}</span></>}
          {run?.status === 'failed' && <><b className="text-warn">Basket not finished.</b> <span>{run.summary}</span></>}
          {!run && 'When the list looks right:'}
        </span>
        <button type="button" disabled={blocked} title={blocked ? 'Check the freezer first' : undefined} onClick={() => onReady()} className="rounded-lg bg-accent px-3 py-1.5 font-semibold text-accent-ink disabled:opacity-50">{filledBefore ? 'Fill again' : "Ready for Sainsbury's"}</button>
      </div>
      <p className="m-0 text-xs text-muted">Claude empties your Sainsbury's trolley first, so nothing from an earlier order stays in, then fills it from this list.</p>
    </div>
  );
}

/** One delivery's list. A top-level component, so ticking doesn't rebuild the list (and lose keyboard focus). */
export function Section({ d, title, items, isTicked, toggle, run, onReady, products, blocked = false, showRun = true }: {
  d: Delivery; title: string; items: ShopItem[]; isTicked: (d: Delivery, item: ShopItem) => boolean;
  toggle: (d: Delivery, item: ShopItem) => Promise<void>; run: BasketRun | null; onReady: (d: Delivery) => void;
  products: Map<string, Product>;
  blocked?: boolean;
  showRun?: boolean;
}) {
  const left = items.filter((i) => !isTicked(d, i)).length;
  const [open, setOpen] = useState(true);
  return (
    <section aria-label={title} className="grid gap-2">
      <FoldHeading title={title} open={open} onToggle={() => setOpen(!open)} aside={`${left} to get`} />
      {showRun && <RunStatus run={run} onReady={() => onReady(d)} blocked={blocked} />}
      {!open ? null : items.length === 0 ? <p className="text-muted">Nothing needed.</p> : (
        // In the order you walk the shop, a heading per part; what's in the trolley drops to the bottom.
        [...AISLES.map((label, n) => ({ label, list: items.filter((i) => !isTicked(d, i) && aisle(i.name) === n) })),
          { label: 'In the trolley', list: items.filter((i) => isTicked(d, i)) }].filter((g) => g.list.length).map((g) => (
          <div key={g.label} className="grid gap-1">
            <h3 className="m-0 mt-1 text-sm font-semibold text-muted">{g.label}</h3>
            <ul className="m-0 divide-y divide-line rounded-2xl border border-line bg-surface p-0">
              {g.list.map((item) => {
                const done = isTicked(d, item);
                const amount = formatQty(item.qty, item.unit, item.approx);
                const product = products.get(item.key);
                const packs = product?.pack_size ? packsNeeded(item.qty, item.unit, Number(product.pack_size), product.pack_unit) : null;
                return (
                  <li key={item.key}>
                    <label className="flex cursor-pointer items-start gap-3 px-4 py-2.5">
                      <input type="checkbox" className="mt-1 h-5 w-5 accent-[var(--accent)]" checked={done} onChange={() => void toggle(d, item)}
                        aria-label={`${amount} ${item.name}`.trim()} />
                      <span className="min-w-0">
                        <span className={`block font-semibold ${done ? 'text-muted line-through' : ''}`}>{amount ? `${amount} ${item.name}` : item.name}</span>
                        {item.forMeals.length > 0 && <span className="block text-[12.5px] text-muted">{item.forMeals[0]?.startsWith('Cupboard') ? item.forMeals[0] : `for ${item.forMeals.join(', ')}`}</span>}
                        {product && <span className="block text-[12.5px] text-teal">{product.product_name}{packs ? ` × ${packs}` : ''}</span>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
