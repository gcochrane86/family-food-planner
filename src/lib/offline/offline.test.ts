import { describe, expect, test, vi } from 'vitest';
import { memoryKv } from './kv';
import { isNetworkError, withOffline } from './offline';

const NET = () => new Error('TypeError: Failed to fetch');
const setup = (raw: Record<string, (...a: never[]) => Promise<unknown>>, opts: { online?: boolean; kv?: ReturnType<typeof memoryKv> } = {}) => {
  let online = opts.online ?? true;
  let now = Date.parse('2026-11-28T14:32:00Z');
  const kv = opts.kv ?? memoryKv();
  const o = withOffline(raw as never, { kv, online: () => online, now: () => now, readWaitMs: 50, schedule: false });
  return { o, repo: o.repo as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>, kv, setOnline: (v: boolean) => { online = v; }, tick: (ms: number) => { now += ms; } };
};

test('isNetworkError knows a lost connection from a real error', () => {
  for (const m of ['TypeError: Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.', 'FunctionsFetchError']) expect(isNetworkError(new Error(m))).toBe(true);
  expect(isNetworkError(new Error('duplicate key value violates unique constraint'))).toBe(false);
});

describe('reading', () => {
  test('a read that works is kept; offline, the kept copy comes back and says when it was saved', async () => {
    const getWeek = vi.fn().mockResolvedValueOnce({ week: { id: 'w1' }, slots: [] }).mockRejectedValue(NET());
    const { o, repo, setOnline } = setup({ getWeek });
    expect(await repo.getWeek('h1', '2026-11-30')).toEqual({ week: { id: 'w1' }, slots: [] });
    expect(o.status().savedAt).toBeNull();
    setOnline(false);
    expect(await repo.getWeek('h1', '2026-11-30')).toEqual({ week: { id: 'w1' }, slots: [] });
    expect(getWeek).toHaveBeenCalledTimes(1);
    expect(o.status().savedAt).toBe(Date.parse('2026-11-28T14:32:00Z'));
  });

  test('a dropped connection (online but failing) also falls back to the kept copy', async () => {
    const listRecipes = vi.fn().mockResolvedValueOnce([{ id: 'r1' }]).mockRejectedValue(NET());
    const { repo } = setup({ listRecipes });
    await repo.listRecipes('h1');
    expect(await repo.listRecipes('h1')).toEqual([{ id: 'r1' }]);
  });

  test('signal so weak it hangs: the kept copy shows after a moment, and the fresh one is kept when it comes', async () => {
    let resolve!: (v: unknown) => void;
    const getRecipe = vi.fn().mockResolvedValueOnce({ id: 'r1', title: 'Old' }).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const { o, repo } = setup({ getRecipe });
    await repo.getRecipe('r1');
    expect(await repo.getRecipe('r1')).toEqual({ id: 'r1', title: 'Old' });
    expect(o.status().savedAt).not.toBeNull();
    resolve({ id: 'r1', title: 'New' });
    await new Promise((r) => setTimeout(r, 0));
    getRecipe.mockRejectedValue(NET());
    expect(await repo.getRecipe('r1')).toEqual({ id: 'r1', title: 'New' });
  });

  test('with nothing kept, an offline read fails as before; a real error is never hidden', async () => {
    const { repo } = setup({ getRecipe: vi.fn().mockRejectedValue(NET()) });
    await expect(repo.getRecipe('r9')).rejects.toThrow('Failed to fetch');
    const listRules = vi.fn().mockResolvedValueOnce([]).mockRejectedValue(new Error('permission denied'));
    const r2 = setup({ listRules });
    await r2.repo.listRules('h1');
    await expect(r2.repo.listRules('h1')).rejects.toThrow('permission denied');
  });

  test('kept copies outlive a reload of the app', async () => {
    const kv = memoryKv();
    const first = setup({ listPantry: vi.fn().mockResolvedValue([{ id: 'p1' }]) }, { kv });
    await first.repo.listPantry('h1');
    await new Promise((r) => setTimeout(r, 0));
    const again = setup({ listPantry: vi.fn().mockRejectedValue(NET()) }, { kv, online: false });
    expect(await again.repo.listPantry('h1')).toEqual([{ id: 'p1' }]);
  });
});

describe('changing things offline', () => {
  test('a tick made offline waits on the phone, shows in the kept ticks at once, and is sent when the signal is back', async () => {
    const getTicks = vi.fn().mockResolvedValue([]);
    const setTick = vi.fn().mockResolvedValue(undefined);
    const { o, repo, setOnline } = setup({ getTicks, setTick });
    await repo.getTicks('w1');
    setOnline(false);
    await repo.setTick('w1', 'sun', 'rice|g@400', true);
    expect(setTick).not.toHaveBeenCalled();
    expect(o.status().pending).toBe(1);
    expect(await repo.getTicks('w1')).toEqual([{ delivery: 'sun', item_key: 'rice|g@400', ticked: true }]);
    setOnline(true);
    await o.flush();
    expect(setTick).toHaveBeenCalledWith('w1', 'sun', 'rice|g@400', true);
    expect(o.status().pending).toBe(0);
  });

  test('a save that fails for lack of signal is kept to send later, not lost', async () => {
    const setQuickDone = vi.fn().mockRejectedValueOnce(NET()).mockResolvedValue(undefined);
    const { o, repo } = setup({ setQuickDone });
    await expect(repo.setQuickDone('q1', true)).resolves.toBeUndefined();
    expect(o.status().pending).toBe(1);
    await o.flush();
    expect(setQuickDone).toHaveBeenCalledTimes(2);
    expect(o.status().pending).toBe(0);
  });

  test('changes go in the order made: while some are waiting, new ones wait behind them', async () => {
    const calls: string[] = [];
    const setTick = vi.fn(async (_w: string, _d: string, k: string) => { calls.push(k); });
    const { o, repo, setOnline } = setup({ setTick });
    setOnline(false);
    await repo.setTick('w1', 'sun', 'a', true);
    setOnline(true);
    await repo.setTick('w1', 'sun', 'b', true);
    expect(calls).toEqual([]);
    await o.flush();
    expect(calls).toEqual(['a', 'b']);
  });

  test('something added to the top-up list offline gets a stand-in, and ticking it later sends with its real id', async () => {
    const listQuick = vi.fn().mockResolvedValue([]);
    const addQuick = vi.fn().mockResolvedValue({ id: 'q-real', household_id: 'h1', name: 'Milk', note: null, done: false, created_at: 'x' });
    const setQuickDone = vi.fn().mockResolvedValue(undefined);
    const { o, repo, setOnline } = setup({ listQuick, addQuick, setQuickDone });
    await repo.listQuick('h1');
    setOnline(false);
    const item = await repo.addQuick('h1', 'Milk') as { id: string; name: string; done: boolean };
    expect(item).toMatchObject({ name: 'Milk', done: false });
    expect(item.id).toMatch(/^offline-/);
    await repo.setQuickDone(item.id, true);
    expect(await repo.listQuick('h1')).toEqual([expect.objectContaining({ id: item.id, name: 'Milk', done: true })]);
    setOnline(true);
    await o.flush();
    expect(addQuick).toHaveBeenCalledWith('h1', 'Milk');
    expect(setQuickDone).toHaveBeenCalledWith('q-real', true);
  });

  test('a fresh read while changes still wait shows those changes on top', async () => {
    const getWeek = vi.fn().mockResolvedValue({ week: { id: 'w1' }, slots: [{ id: 's1', plan_week_id: 'w1', date: '2026-12-01', slot: 'lunch', mode: 'routine' }] });
    const saveSlots = vi.fn().mockRejectedValueOnce(NET());
    const { repo } = setup({ getWeek, saveSlots });
    await repo.saveSlots([{ id: 's1', plan_week_id: 'w1', date: '2026-12-01', slot: 'lunch', mode: 'out' }]);
    expect(((await repo.getWeek('h1', '2026-11-30')) as { slots: { mode: string }[] }).slots[0].mode).toBe('out');
  });

  test('a change the server turns down is dropped with a note, and the rest still go', async () => {
    const setStaple = vi.fn().mockRejectedValueOnce(new Error('row not found')).mockResolvedValue(undefined);
    const { o, repo, setOnline } = setup({ setStaple });
    setOnline(false);
    await repo.setStaple('p1', 'out');
    await repo.setStaple('p2', 'have');
    setOnline(true);
    await o.flush();
    expect(setStaple).toHaveBeenCalledTimes(2);
    expect(o.status()).toMatchObject({ pending: 0, dropped: 1 });
  });

  test('if the signal goes again while sending, the rest wait', async () => {
    const setTick = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(NET());
    const { o, repo, setOnline } = setup({ setTick });
    setOnline(false);
    await repo.setTick('w1', 'sun', 'a', true);
    await repo.setTick('w1', 'sun', 'b', true);
    setOnline(true);
    await o.flush();
    expect(o.status().pending).toBe(1);
  });

  test('changes waiting outlive a reload of the app', async () => {
    const kv = memoryKv();
    const first = setup({ setTick: vi.fn() }, { kv, online: false });
    await first.repo.setTick('w1', 'sun', 'a', true);
    await new Promise((r) => setTimeout(r, 0));
    const setTick = vi.fn().mockResolvedValue(undefined);
    const again = setup({ setTick }, { kv });
    await again.o.ready;
    expect(again.o.status().pending).toBe(1);
    await again.o.flush();
    expect(setTick).toHaveBeenCalledWith('w1', 'sun', 'a', true);
  });

  test('things that need signal (sending to Sainsbury\'s, approving) are never queued: they fail as before', async () => {
    const requestRun = vi.fn().mockRejectedValue(NET());
    const { o, repo } = setup({ requestRun });
    await expect(repo.requestRun('w1', 'sun', true)).rejects.toThrow('Failed to fetch');
    expect(o.status().pending).toBe(0);
  });
});

test('signing out forgets every saved copy and anything waiting', async () => {
  const kv = memoryKv();
  const { o, repo, setOnline } = setup({ listPantry: vi.fn().mockResolvedValueOnce([{ id: 'p1' }]).mockRejectedValue(NET()), setTick: vi.fn() }, { kv });
  await repo.listPantry('h1');
  setOnline(false);
  await repo.setTick('w1', 'sun', 'a', true);
  await o.forget();
  expect(o.status().pending).toBe(0);
  expect(await kv.all()).toEqual([]);
  await expect(repo.listPantry('h1')).rejects.toBeDefined();
});
