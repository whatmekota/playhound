import { toRaw } from 'vue'

/**
 * A steady key for a row whose object has no id of its own (a rule's conditions and actions).
 *
 * Kept beside the objects, not in them: nothing new is written into what is saved, so a config
 * from any version loads and saves exactly as before. Keyed by the raw object, so the reactive
 * proxy and the object under it share one id.
 */
const ids = new WeakMap<object, number>()
let next = 1

export function rowId(row: object): number {
  const raw = toRaw(row)
  let id = ids.get(raw)
  if (id === undefined) {
    id = next++
    ids.set(raw, id)
  }
  return id
}

/** A row replaced by a new object (its kind changed) keeps its key, so it is not torn down. */
export function keepRowId<T extends object>(from: object, to: T): T {
  ids.set(toRaw(to), rowId(from))
  return to
}
