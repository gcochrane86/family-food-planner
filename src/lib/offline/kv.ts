// Where the offline copies and the changes waiting to send are kept on the device: IndexedDB (it holds far more than
// localStorage, and keeps Maps and Sets as they are), or memory where there's no IndexedDB (tests, private windows).

export interface Kv {
  all(): Promise<[string, unknown][]>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

export function memoryKv(): Kv {
  const m = new Map<string, unknown>();
  return {
    all: async () => [...m.entries()].map(([k, v]) => [k, structuredClone(v)] as [string, unknown]),
    set: async (k, v) => { m.set(k, structuredClone(v)); },
    del: async (k) => { m.delete(k); },
  };
}

const STORE = 'kv';

/** IndexedDB, or memory when it can't be opened. */
export function deviceKv(name = 'ffp-offline'): Kv {
  if (typeof indexedDB === 'undefined') return memoryKv();
  let opened: Promise<IDBDatabase> | null = null;
  const open = () => (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
  const run = <T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> =>
    open().then((db) => new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  const fallback = memoryKv();
  let broken = false;
  const safely = async <T>(idb: () => Promise<T>, mem: () => Promise<T>): Promise<T> => {
    if (broken) return mem();
    try { return await idb(); } catch { broken = true; return mem(); }
  };
  return {
    all: () => safely(async () => {
      const [keys, values] = await Promise.all([run<IDBValidKey[]>('readonly', (s) => s.getAllKeys()), run<unknown[]>('readonly', (s) => s.getAll())]);
      return (keys ?? []).map((k, i) => [String(k), values?.[i]] as [string, unknown]);
    }, fallback.all),
    set: (k, v) => safely(async () => { await run('readwrite', (s) => s.put(v, k)); }, () => fallback.set(k, v)),
    del: (k) => safely(async () => { await run('readwrite', (s) => s.delete(k)); }, () => fallback.del(k)),
  };
}
