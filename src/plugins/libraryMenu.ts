import type { LibraryMenuItemDef } from './types'
import type { MenuItem } from '~/components/ui/menu'

/**
 * Items a plugin adds to a library video's menu (ctx.library.menu, API 19):
 * checking what it hands in, and making menu rows of every plugin's items.
 */

/** A plugin's menu holds this many items at most; the rest are left out. */
export const MAX_MENU_ITEMS = 8
/** A label longer than this is cut. */
export const MAX_MENU_LABEL = 60
/** From this many items on, a plugin's items go in a submenu under its name. */
const SUBMENU_FROM = 3

/** One item as the host keeps it: `T` is what its `run` is handed. */
export interface MenuEntry<T> {
  id: string
  label: string
  /** An inline SVG, as a command's. */
  icon?: string
  /** Shown for a selection of several videos too. */
  multiple: boolean
  run: (targets: T) => void | Promise<void>
}

function cutLabel(label: string): string {
  const s = label.trim()
  return s.length > MAX_MENU_LABEL ? `${s.slice(0, MAX_MENU_LABEL - 1).trimEnd()}…` : s
}

/**
 * What library.menu() was given, as items to keep: the first
 * MAX_MENU_ITEMS, labels cut to MAX_MENU_LABEL, a repeated id replacing the
 * one before. Throws only for something that isn't a list of items.
 */
export function cleanMenuItems(raw: unknown): { items: MenuEntry<Parameters<LibraryMenuItemDef['run']>[0]>[], dropped: number } {
  if (raw === null || raw === undefined)
    return { items: [], dropped: 0 }
  if (!Array.isArray(raw))
    throw new TypeError('library.menu takes a list of { id, label, run, icon?, multiple? } (or null for none)')
  const byId = new Map<string, MenuEntry<Parameters<LibraryMenuItemDef['run']>[0]>>()
  for (const def of raw as Partial<LibraryMenuItemDef>[]) {
    if (!def || typeof def.id !== 'string' || !def.id || typeof def.label !== 'string' || !def.label.trim() || typeof def.run !== 'function')
      throw new TypeError('library.menu: each item is { id, label, run, icon?, multiple? }')
    byId.set(def.id, {
      id: def.id,
      label: cutLabel(def.label),
      icon: typeof def.icon === 'string' && def.icon ? def.icon : undefined,
      multiple: def.multiple === true,
      run: def.run,
    })
  }
  const all = [...byId.values()]
  return { items: all.slice(0, MAX_MENU_ITEMS), dropped: Math.max(0, all.length - MAX_MENU_ITEMS) }
}

/**
 * The rows plugins add to the menu of `count` library videos: nothing when
 * no item applies, else a separator and then, per plugin, a submenu under
 * its name (three items or more) or its one or two items under a heading
 * with its name, as the command palette groups a plugin's commands.
 * Submenus come first, so a row never reads as part of the heading above.
 * An item shows for one video, and for several only if it says `multiple`.
 */
export function pluginMenuEntries<I extends Pick<MenuEntry<never>, 'id' | 'label' | 'icon' | 'multiple'>, G extends { name: string }>(
  groups: readonly (G & { items: readonly I[] })[],
  count: number,
  on: {
    /** The user picked this item. */
    run: (group: G, item: I) => void
    /** Open a plugin's submenu in the menu's place. */
    open: (items: MenuItem[]) => void
  },
): MenuItem[] {
  if (count < 1)
    return []
  const row = (g: G, it: I): MenuItem => ({ label: it.label, icon: 'i-carbon-application', svg: it.icon, run: () => on.run(g, it) })
  const subs: MenuItem[] = []
  const inline: MenuItem[] = []
  for (const g of groups) {
    const shown = g.items.filter(it => count === 1 || it.multiple).slice(0, MAX_MENU_ITEMS)
    if (!shown.length)
      continue
    const rows = shown.map(it => row(g, it))
    if (shown.length >= SUBMENU_FROM)
      subs.push({ label: g.name, icon: 'i-carbon-application', submenu: true, run: () => on.open([{ heading: true, label: g.name }, ...rows]) })
    else
      inline.push({ heading: true, label: g.name }, ...rows)
  }
  return subs.length || inline.length ? [{ separator: true }, ...subs, ...inline] : []
}
