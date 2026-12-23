import type { MenuItem } from '~/components/ui/menu'
import type { LibraryVideo, PluginContext } from '~/plugins/types'
import type { VideoEntry } from '~/stores/libraryStore'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEntryActions } from '~/components/library/useEntryActions'
import { useToast } from '~/composables/useToast'
import { cleanMenuItems, MAX_MENU_ITEMS, MAX_MENU_LABEL, pluginMenuEntries } from '~/plugins/libraryMenu'
import { PLUGIN_API, readManifest } from '~/plugins/manifest'
import { cleanProvidedList, entryOf, MAX_PROVIDED } from '~/plugins/provider'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePluginStore } from '~/stores/pluginStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

const stops: (() => void)[] = []
function plugin(id = 'demo', permissions: string[] = ['library']) {
  const c = usePluginStore().contextFor(readManifest({ id, name: `Plugin ${id}`, version: '1.0.0', api: 19, permissions }))
  stops.push(c.stop)
  return c.ctx as PluginContext
}

/** A library video another app provides: an entry with no file behind it. */
function video(id: string): VideoEntry {
  return entryOf(cleanProvidedList([{ id, title: `Video ${id}`, url: `https://example.test/${id}.mp4` }]).videos[0], 'stash', 'Stash')
}

const labels = (items: MenuItem[]) => items.map(i => i.separator ? '—' : i.heading ? `# ${i.label}` : i.submenu ? `${i.label} ▸` : i.label)
const tick = () => new Promise(r => setTimeout(r))
const { toasts, dismiss } = useToast()

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  for (const t of [...toasts])
    dismiss(t.id)
})
afterEach(() => stops.splice(0).forEach(s => s()))

describe('plugin API 19', () => {
  it('speaks API 19 and says how many videos a source can hold', () => {
    expect(PLUGIN_API).toBe(19)
    expect(MAX_PROVIDED).toBe(100_000)
    expect(plugin().library.maxProvided).toBe(100_000)
    // Reading the limit needs no permission.
    expect(plugin('bare', []).library.maxProvided).toBe(100_000)
  })

  it('keeps a plugin\'s menu items, each call replacing the ones before', () => {
    const store = usePluginStore()
    const ctx = plugin()
    expect(store.menuGroups).toHaveLength(0)
    ctx.library.menu([{ id: 'open', label: 'Open in my app', run: () => {} }, { id: 'send', label: 'Send', multiple: true, icon: '<svg/>', run: () => {} }])
    expect(store.menuGroups.map(p => p.manifest.id)).toEqual(['demo'])
    expect(store.menuGroups[0].menu).toMatchObject([{ id: 'open', label: 'Open in my app', multiple: false }, { id: 'send', multiple: true, icon: '<svg/>' }])
    ctx.library.menu([{ id: 'only', label: 'Only', run: () => {} }])
    expect(store.menuGroups[0].menu!.map(i => i.id)).toEqual(['only'])
    ctx.library.menu([])
    expect(store.menuGroups).toHaveLength(0)
    ctx.library.menu([{ id: 'only', label: 'Only', run: () => {} }])
    ctx.library.menu(null)
    expect(store.menuGroups).toHaveLength(0)
  })

  it('refuses a plugin without the library permission, and what is not a list of items', () => {
    const bare = plugin('bare', ['player'])
    expect(() => bare.library.menu([{ id: 'a', label: 'A', run: () => {} }])).toThrow(/"library" permission/)
    expect(usePluginStore().menuGroups).toHaveLength(0)
    const ctx = plugin()
    expect(() => ctx.library.menu({} as any)).toThrow(TypeError)
    expect(() => ctx.library.menu([{ id: 'a', label: 'A' } as any])).toThrow(TypeError)
    expect(() => ctx.library.menu([{ id: '', label: 'A', run: () => {} }])).toThrow(TypeError)
  })

  it('takes the items away when the plugin stops', () => {
    const store = usePluginStore()
    plugin().library.menu([{ id: 'a', label: 'A', run: () => {} }])
    expect(store.menuGroups).toHaveLength(1)
    stops.splice(0).forEach(s => s())
    expect(store.menuGroups).toHaveLength(0)
    expect(store.plugins.find(p => p.manifest.id === 'demo')!.menu).toEqual([])
  })

  it('keeps eight items and sixty characters of a label, without throwing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = plugin()
    ctx.library.menu(Array.from({ length: 12 }, (_, i) => ({ id: `i${i}`, label: i ? `Item ${i}` : 'x'.repeat(200), run: () => {} })))
    const kept = usePluginStore().menuGroups[0].menu!
    expect(kept.map(i => i.id)).toEqual(['i0', 'i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7'])
    expect(kept).toHaveLength(MAX_MENU_ITEMS)
    expect(kept[0].label).toHaveLength(MAX_MENU_LABEL)
    expect(kept[0].label.endsWith('…')).toBe(true)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
    // The same id twice is one item: the later one.
    expect(cleanMenuItems([{ id: 'a', label: 'One', run: () => {} }, { id: 'a', label: 'Two', run: () => {} }]).items.map(i => i.label)).toEqual(['Two'])
  })

  it('hands run the videos as library.list() gives them, always a list', async () => {
    const store = usePluginStore()
    const library = useLibraryStore()
    const [a, b] = [video('a'), video('b')]
    library.provide('stash', [a, b])
    const ctx = plugin()
    const seen: LibraryVideo[][] = []
    ctx.library.menu([{ id: 'open', label: 'Open', multiple: true, run: (videos) => { seen.push(videos) } }])
    const item = store.menuGroups[0].menu![0]
    await store.runMenuItem(store.menuGroups[0], item, [a])
    await store.runMenuItem(store.menuGroups[0], item, [a, b])
    expect(seen.map(v => v.map(x => x.id))).toEqual([[a.name], [a.name, b.name]])
    const listed = (await ctx.library.list()).find(v => v.id === a.name)
    expect(seen[0][0]).toEqual(listed)
  })

  it('contains a run that throws or rejects: a toast naming the plugin, nothing unhandled', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = usePluginStore()
    const ctx = plugin()
    ctx.library.menu([
      { id: 'throws', label: 'Throws', run: () => { throw new Error('boom') } },
      { id: 'rejects', label: 'Rejects', run: async () => { throw new Error('later') } },
    ])
    const p = store.menuGroups[0]
    await expect(store.runMenuItem(p, p.menu![0], [video('a')])).resolves.toBeUndefined()
    await expect(store.runMenuItem(p, p.menu![1], [video('a')])).resolves.toBeUndefined()
    expect(toasts.map(t => [t.message, t.detail])).toEqual([['Throws failed', 'Plugin demo: boom'], ['Rejects failed', 'Plugin demo: later']])
    err.mockRestore()
  })

  it('does nothing for an item picked after its plugin stopped', async () => {
    const store = usePluginStore()
    const run = vi.fn()
    plugin().library.menu([{ id: 'a', label: 'A', run }])
    const p = store.menuGroups[0]
    const item = p.menu![0]
    stops.splice(0).forEach(s => s())
    await store.runMenuItem(p, item, [video('a')])
    expect(run).not.toHaveBeenCalled()
  })
})

describe('plugins\' rows in a library video\'s menu', () => {
  const item = (id: string, multiple = false, icon?: string) => ({ id, label: `Do ${id}`, multiple, icon })
  const none = { run: () => {}, open: () => {} }

  it('adds nothing when no plugin has an item for these videos', () => {
    expect(pluginMenuEntries([], 1, none)).toEqual([])
    expect(pluginMenuEntries([{ name: 'Solo', items: [] }], 1, none)).toEqual([])
    expect(pluginMenuEntries([{ name: 'Solo', items: [item('a')] }], 3, none)).toEqual([])
  })

  it('puts one or two items inline under the plugin\'s name, after a separator', () => {
    const rows = pluginMenuEntries([{ name: 'Solo', items: [item('a', false, '<svg/>'), item('b')] }], 1, none)
    expect(labels(rows)).toEqual(['—', '# Solo', 'Do a', 'Do b'])
    expect(rows[2].svg).toBe('<svg/>')
    expect(rows[3].svg).toBeUndefined()
    expect(rows[3].icon).toBe('i-carbon-application')
  })

  it('puts three or more behind a submenu named after the plugin, submenus first', () => {
    const opened: MenuItem[][] = []
    const picked: string[] = []
    const groups = [
      { name: 'Solo', items: [item('a')] },
      { name: 'Many', items: [item('x'), item('y'), item('z', true)] },
    ]
    const on = { run: (g: typeof groups[number], i: { id: string }) => picked.push(`${g.name}/${i.id}`), open: (m: MenuItem[]) => opened.push(m) }
    const rows = pluginMenuEntries(groups, 1, on)
    expect(labels(rows)).toEqual(['—', 'Many ▸', '# Solo', 'Do a'])
    rows[1].run!()
    expect(labels(opened[0])).toEqual(['# Many', 'Do x', 'Do y', 'Do z'])
    opened[0][2].run!()
    rows[3].run!()
    expect(picked).toEqual(['Many/y', 'Solo/a'])
  })

  it('shows only the items that take several videos for a selection', () => {
    const groups = [
      { name: 'Solo', items: [item('a')] },
      { name: 'Many', items: [item('x'), item('y', true), item('z')] },
    ]
    // One of Many's three applies: it is inline now, not a submenu.
    expect(labels(pluginMenuEntries(groups, 4, none))).toEqual(['—', '# Many', 'Do y'])
  })
})

describe('the library menu with plugins', () => {
  const host = (items: MenuItem[]) => labels(items)

  it('is the same as before while no plugin adds anything, and ends with the plugins\' rows when one does', async () => {
    const store = usePluginStore()
    const actions = useEntryActions({ play: () => {} })
    const [a, b] = [video('a'), video('b')]
    const at = { x: 0, y: 0 }
    const before = host(actions.menuFor([a], at))
    const ctx = plugin()
    expect(host(actions.menuFor([a], at))).toEqual(before)

    const seen: string[][] = []
    ctx.library.menu([{ id: 'open', label: 'Open in my app', run: (v) => { seen.push(v.map(x => x.id)) } }])
    const extra: MenuItem[] = [{ label: 'Select', run: () => {} }]
    // On a video a plugin provided, like on any other; after the list's own extra items.
    const one = actions.menuFor([a], at, extra)
    expect(host(one)).toEqual([...before, '—', 'Select', '—', '# Plugin demo', 'Open in my app'])
    // Not for a selection: the item doesn't say `multiple`.
    expect(host(actions.menuFor([a, b], at)).includes('Open in my app')).toBe(false)

    one.at(-1)!.run!()
    await tick()
    await tick()
    expect(seen).toEqual([[a.name]])

    // Switched off: gone again.
    stops.splice(0).forEach(s => s())
    expect(host(actions.menuFor([a], at))).toEqual(before)
    expect(store.menuGroups).toHaveLength(0)
  })
})
