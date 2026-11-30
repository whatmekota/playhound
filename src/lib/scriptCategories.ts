/**
 * Which script categories the EroScripts view lists: Free Scripts (on by default) and Paid Scripts
 * (off by default, the user turns it on). Pure: the choice, the list path it needs and the local
 * clean-up of what comes back. Forum category ids: Scripts 5, Free 14, Paid 15.
 */
export interface CategoryChoice { free: boolean, paid: boolean }

export const FREE_CATEGORY = 14
export const PAID_CATEGORY = 15

const FREE_PATH = '/c/scripts/free-scripts/14/l'
const PAID_PATH = '/c/scripts/paid-scripts/15/l'
/** The parent lists free and paid mixed (plus Archive, Incomplete and its own topics). */
const BOTH_PATH = '/c/scripts/5/l'

export const DEFAULT_CATEGORIES: CategoryChoice = { free: true, paid: false }

export const CATEGORY_NAMES: Record<number, string> = {
  5: 'Scripts',
  [FREE_CATEGORY]: 'Free scripts',
  [PAID_CATEGORY]: 'Paid scripts',
  21: 'Incomplete scripts',
  31: 'Archive',
}

/** A category id as a chip label: its name when known. */
export const categoryLabel = (id: string | number) => CATEGORY_NAMES[Number(id)] ?? `Category ${id}`

/** Neither picked is not a list: it falls back to the default (free only). */
export function effectiveChoice(c: CategoryChoice): CategoryChoice {
  return c.free || c.paid ? c : DEFAULT_CATEGORIES
}

/** What storage held (maybe nothing, maybe from another version) as the choice. */
export function parseCategories(raw: unknown): CategoryChoice {
  const o = (raw ?? {}) as Partial<Record<keyof CategoryChoice, unknown>>
  return effectiveChoice({ free: o.free !== false, paid: o.paid === true })
}

/** Turn one category on or off. The last one on stays on (a list needs a category). */
export function toggleCategory(c: CategoryChoice, k: keyof CategoryChoice): CategoryChoice {
  const next = { ...c, [k]: !c[k] }
  return next.free || next.paid ? next : c
}

/** The list path (the base `topicListPath` takes): one request per page whatever the choice. */
export function categoryListBase(c: CategoryChoice): string {
  const e = effectiveChoice(c)
  return e.free && e.paid ? BOTH_PATH : e.paid ? PAID_PATH : FREE_PATH
}

/**
 * Drop what the choice leaves out. A topic with no known category stays (nothing says it is paid).
 * `strict` (the parent list, both on) also drops every category but free and paid.
 */
export function inChosenCategories<T extends { category_id?: unknown }>(topics: readonly T[], c: CategoryChoice, strict = false): T[] {
  const e = effectiveChoice(c)
  return topics.filter((t) => {
    const id = t.category_id
    if (typeof id !== 'number')
      return true
    if (id === FREE_CATEGORY)
      return e.free
    if (id === PAID_CATEGORY)
      return e.paid
    return !strict
  })
}

/** Whether the list loaded from this choice's base holds categories beyond the two. */
export const needsStrict = (c: CategoryChoice) => categoryListBase(c) === BOTH_PATH
