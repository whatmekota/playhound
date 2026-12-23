/**
 * Word of writes to IndexedDB's `meta` and `vidmeta` stores, from lib/idb to
 * whoever keeps a copy of them in memory (lib/libraryCache). A module of its
 * own so neither has to know the other.
 */

/** One key and its new value (undefined: deleted), or a null key for many records at once ('*': every store). */
export type StoreChange = (store: string, key: string | null, value?: unknown) => void

const listeners = new Set<StoreChange>()

export function onStoreChange(fn: StoreChange): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function storeChanged(store: string, key: string | null, value?: unknown) {
  for (const fn of listeners) {
    try {
      fn(store, key, value)
    }
    catch {}
  }
}
