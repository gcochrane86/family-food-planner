// Working with no signal (in a shop, say). Every read that works is kept on the device; with no connection (or one
// too weak to answer within a moment) the kept copy comes back instead, and the app says when it was saved. Simple
// changes (ticks, the top-up list, the cupboard, the week's meals) made offline wait on the device, show at once in the
// kept copies, and are sent in order when the signal is back. Anything that needs a server to act (sending to
// Sainsbury's, approving, Claude, photos) still needs signal and fails as before.
import type { Kv } from './kv';

/** Reads whose results are kept for offline use. */
const READS = new Set([
  'getHousehold', 'listMembers', 'getWeekPattern', 'getSettings', 'listRules', 'listEquipment', 'listPrepPhotos', 'listStaples',
  'listRecipes', 'listIngredientNames', 'getRecipe', 'getWeek', 'listBasics', 'listAdhoc', 'listQuick', 'listOrders', 'getRuns',
  'listProducts', 'getTicks', 'getWeekPlanRequest', 'recentDinnerIds', 'getCookidooRun', 'getCookidooSend', 'getFreshStart', 'listPrepared',
  'listPantry', 'getRework', 'listImports', 'photoPaths',
]);

type Value = unknown;
type Entry = { value: Value; at: number };
type Op = { id: string; method: string; args: unknown[]; at: string; standIn?: string };
type Patch = (args: unknown[], read: string, readArgs: unknown[], value: Value, op: Op) => Value;

const arr = <T>(v: Value): T[] | null => (Array.isArray(v) ? (v as T[]) : null);
const withId = <T extends { id?: string }>(list: T[], id: unknown, change: (x: T) => T) => list.map((x) => (x.id === id ? change(x) : x));

/** Changes that can wait for the signal, and how each shows in the kept copies meanwhile. */
const QUEUED: Record<string, Patch> = {
  setTick: ([weekId, delivery, key, ticked], read, [w], v) => {
    const list = read === 'getTicks' && w === weekId ? arr<{ delivery: string; item_key: string; ticked: boolean }>(v) : null;
    if (!list) return v;
    const rest = list.filter((t) => !(t.delivery === delivery && t.item_key === key));
    return [...rest, { delivery, item_key: key, ticked }];
  },
  setStaple: ([id, status], read, _r, v) => (read === 'listStaples' && arr(v) ? withId(arr<{ id: string }>(v)!, id, (x) => ({ ...x, status })) : v),
  setQuickDone: ([id, done], read, _r, v) => (read === 'listQuick' && arr(v) ? withId(arr<{ id: string }>(v)!, id, (x) => ({ ...x, done })) : v),
  clearQuickDone: ([hid], read, [h], v) => (read === 'listQuick' && h === hid && arr(v) ? arr<{ done: boolean }>(v)!.filter((x) => !x.done) : v),
  addQuick: ([hid, name, note], read, [h], v, op) => {
    const list = read === 'listQuick' && h === hid ? arr<{ id: string }>(v) : null;
    if (!list || !op.standIn || list.some((x) => x.id === op.standIn)) return v;
    return [...list, { id: op.standIn, household_id: hid, name, note: note ?? null, done: false, created_at: op.at }];
  },
  saveSlots: ([slots], read, _r, v) => {
    if (read !== 'getWeek' || !v || typeof v !== 'object') return v;
    const w = v as { week: { id: string } | null; slots: { id?: string; plan_week_id?: string; date: string; slot: string }[] };
    const mine = (slots as typeof w.slots).filter((s) => s.plan_week_id === w.week?.id);
    if (!mine.length) return v;
    const same = (a: (typeof w.slots)[number], b: (typeof w.slots)[number]) => (a.id && b.id ? a.id === b.id : a.date === b.date && a.slot === b.slot);
    return { ...w, slots: w.slots.map((s) => mine.find((m) => same(m, s)) ?? s) };
  },
  setPreparedPortions: ([id, portions], read, _r, v) => (read === 'listPrepared' && arr(v) ? withId(arr<{ id: string }>(v)!, id, (x) => ({ ...x, portions })) : v),
  removePantryItem: ([id], read, _r, v) => (read === 'listPantry' && arr(v) ? arr<{ id: string }>(v)!.filter((x) => x.id !== id) : v),
  setPrepAhead: (_a, _r, _ra, v) => v,
  setAdhocTick: (_a, _r, _ra, v) => v,
  rateRecipe: (_a, _r, _ra, v) => v,
  setReheatsWell: (_a, _r, _ra, v) => v,
  setOffice: (_a, _r, _ra, v) => v,
};

/** A lost or missing connection, as fetch and Supabase report it (Chrome, Safari, Firefox and Edge Functions). */
export function isNetworkError(e: unknown): boolean {
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /failed to fetch|load failed|networkerror|network request failed|fetcherror|internet connection appears to be offline/i.test(m);
}

export interface OfflineStatus {
  /** When the copy on screen was saved, if a read came from the device; null when the last read was live. */
  savedAt: number | null;
  /** Changes waiting to send. */
  pending: number;
  sending: boolean;
  /** Changes the server turned down when they were sent (so they didn't happen). */
  dropped: number;
}

const keyOf = (method: string, args: unknown[]) => `${method}:${JSON.stringify(args)}`;
const splitKey = (key: string): [string, unknown[]] => { const i = key.indexOf(':'); return [key.slice(0, i), JSON.parse(key.slice(i + 1))]; };

export function withOffline<R extends object>(raw: R, o: {
  kv: Kv; online?: () => boolean; now?: () => number; readWaitMs?: number;
  /** Send waiting changes on their own (when the signal comes back, and every so often): off in tests. */
  schedule?: boolean;
}) {
  const online = o.online ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const now = o.now ?? Date.now;
  const wait = o.readWaitMs ?? 6000;
  const call = (method: string, args: unknown[]) => (raw as Record<string, (...a: unknown[]) => Promise<Value>>)[method](...args);

  const kept = new Map<string, Entry>();
  let queue: Op[] = [];
  let ids: Record<string, string> = {};
  let status: OfflineStatus = { savedAt: null, pending: 0, sending: false, dropped: 0 };
  const listeners = new Set<() => void>();
  const set = (s: Partial<OfflineStatus>) => { status = { ...status, ...s }; listeners.forEach((l) => l()); };

  const ready = o.kv.all().then((rows) => {
    for (const [k, v] of rows) {
      if (k === 'queue') queue = (v as Op[]) ?? [];
      else if (k === 'ids') ids = (v as Record<string, string>) ?? {};
      else if (k.startsWith('r:')) kept.set(k.slice(2), v as Entry);
    }
    set({ pending: queue.length });
  }).catch(() => {});

  const keep = (key: string, value: Value) => { const e = { value, at: now() }; kept.set(key, e); void o.kv.set(`r:${key}`, e).catch(() => {}); };
  const saveQueue = () => { void o.kv.set('queue', queue).catch(() => {}); void o.kv.set('ids', ids).catch(() => {}); set({ pending: queue.length }); };
  /** A read's value with every waiting change applied on top. */
  const withQueued = (key: string, value: Value) => {
    const [read, readArgs] = splitKey(key);
    return queue.reduce((v, op) => QUEUED[op.method](op.args, read, readArgs, v, op), value);
  };
  const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));

  async function read(method: string, args: unknown[]): Promise<Value> {
    await ready;
    const key = keyOf(method, args);
    const have = kept.get(key);
    const fromDevice = () => { set({ savedAt: have!.at }); return clone(withQueued(key, have!.value)); };
    if (!online() && have) return fromDevice();
    const live = call(method, args).then((v) => { keep(key, v); set({ savedAt: null }); return clone(withQueued(key, v)); });
    if (!have) return live;
    const SLOW = Symbol('slow');
    try {
      const first = await Promise.race([live, new Promise((r) => setTimeout(() => r(SLOW), wait))]);
      if (first !== SLOW) return first;
      live.catch(() => {}); // it may still arrive, and is kept when it does
      return fromDevice();
    } catch (e) {
      if (isNetworkError(e)) return fromDevice();
      throw e;
    }
  }

  function enqueue(method: string, args: unknown[]): Value {
    const op: Op = { id: `${now()}-${Math.random().toString(36).slice(2, 8)}`, method, args, at: new Date(now()).toISOString() };
    let standIn: Value;
    if (method === 'addQuick') {
      // Something new needs an id now: a stand-in, swapped for the real one when it's sent.
      const [hid, name, note] = args as [string, string, string | null | undefined];
      op.standIn = `offline-${op.id}`;
      standIn = { id: op.standIn, household_id: hid, name, note: note ?? null, done: false, created_at: op.at };
    }
    queue.push(op);
    saveQueue();
    if (o.schedule !== false) setTimeout(() => void flush(), 0);
    return clone(standIn);
  }

  async function write(method: string, args: unknown[]): Promise<Value> {
    await ready;
    if (!online() || queue.length) return enqueue(method, args);
    try {
      return await call(method, args);
    } catch (e) {
      if (isNetworkError(e)) return enqueue(method, args);
      throw e;
    }
  }

  const real = (a: unknown) => (typeof a === 'string' && ids[a] ? ids[a] : a);

  /** Sends what's waiting, in order. Stops when the signal goes again; drops a change the server turns down. */
  async function flush(): Promise<void> {
    await ready;
    if (status.sending || !queue.length || !online()) return;
    set({ sending: true });
    try {
      while (queue.length) {
        const op = queue[0];
        try {
          const res = await call(op.method, op.args.map(real)) as { id?: string } | undefined;
          if (op.standIn && res?.id) {
            ids[op.standIn] = res.id;
            // The saved list keeps it, so it's still there if the signal goes again before the next fresh read.
            const key = keyOf('listQuick', [op.args[0]]);
            const k = kept.get(key);
            if (k && Array.isArray(k.value) && !k.value.some((x: { id?: string }) => x.id === res.id)) keep(key, [...k.value, res]);
          }
        } catch (e) {
          if (isNetworkError(e)) break;
          set({ dropped: status.dropped + 1 });
        }
        queue.shift();
        saveQueue();
      }
    } finally {
      set({ sending: false });
    }
  }

  if (o.schedule !== false && typeof window !== 'undefined') {
    window.addEventListener('online', () => void flush());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void flush(); });
    setInterval(() => { if (queue.length) void flush(); }, 30_000);
    void ready.then(() => flush());
  }

  const repo = new Proxy(raw, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || typeof v !== 'function') return v;
      if (READS.has(prop)) return (...args: unknown[]) => read(prop, args);
      if (prop in QUEUED) return (...args: unknown[]) => write(prop, args);
      return v;
    },
  }) as R;

  return {
    repo,
    ready,
    flush,
    status: () => status,
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    /** The server turned some changes down: the note has been read. */
    clearDropped: () => set({ dropped: 0 }),
    /** Signing out: nothing of this household stays on the device. */
    async forget(): Promise<void> {
      await ready;
      const keys = [...kept.keys()].map((k) => `r:${k}`);
      kept.clear(); queue = []; ids = {};
      await Promise.all([...keys, 'queue', 'ids'].map((k) => o.kv.del(k).catch(() => {})));
      set({ savedAt: null, pending: 0, sending: false, dropped: 0 });
    },
  };
}
