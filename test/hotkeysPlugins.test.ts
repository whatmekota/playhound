import type { PluginContext } from '~/plugins/types'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { chordFromString, chordToString } from '~/lib/hotkeys'
import { readManifest } from '~/plugins/manifest'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { usePluginStore } from '~/stores/pluginStore'

// jsdom has no IndexedDB; the plugin store only touches it to install and read settings.
vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

const k = (s: string) => chordFromString(s)!
const stops: (() => void)[] = []
function plugin(pid: string) {
  const c = usePluginStore().contextFor(readManifest({ id: pid, name: `Plugin ${pid}`, version: '1.0.0', api: 9 }))
  stops.push(c.stop)
  return c.ctx as PluginContext
}
/** The key a plugin's command holds now, as kept ("Shift+KeyK"), or null. */
function keyOf(pid: string, cid: string) {
  const cmd = usePluginStore().plugins.find(p => p.manifest.id === pid)?.commands.find(c => c.id === cid)
  return cmd?.kbd ? chordToString(cmd.kbd) : null
}
function run() {}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  stops.splice(0).forEach(s => s())
  vi.restoreAllMocks()
})

describe('plugins\' shortcuts and the keys the user set', () => {
  it('keeps plugins off playhound\'s keys, the player\'s included', () => {
    const ctx = plugin('demo')
    expect(ctx.commands.register({ id: 'a', title: 'A', kbd: 'E', run })).toBe(false) // edge
    expect(ctx.commands.register({ id: 'b', title: 'B', kbd: 'F', run })).toBe(false) // fullscreen
    expect(ctx.commands.register({ id: 'c', title: 'C', kbd: 'Shift+G', run })).toBe(false) // finish
    expect(ctx.commands.keyFree('1')).toBe(false)
    expect(ctx.commands.register({ id: 'd', title: 'D', kbd: ['E', 'Shift+K'], run })).toBe(true)
    expect(keyOf('demo', 'd')).toBe('Shift+KeyK')
  })

  it('lets a plugin have a key the user moved playhound off, and refuses one they moved it onto', () => {
    const hotkeys = useHotkeyStore()
    hotkeys.setKeys('edge', [k('KeyK')])
    const ctx = plugin('demo')
    expect(ctx.commands.keyFree('E')).toBe(true)
    expect(ctx.commands.keyFree('K')).toBe(false)
    expect(ctx.commands.register({ id: 'a', title: 'A', kbd: 'E', run })).toBe(true)
    expect(ctx.commands.register({ id: 'b', title: 'B', kbd: 'K', run })).toBe(false)
  })

  it('takes a plugin\'s key away when the user gives it to playhound', async () => {
    const ctx = plugin('demo')
    ctx.commands.register({ id: 'a', title: 'A', kbd: 'Shift+K', run })
    expect(keyOf('demo', 'a')).toBe('Shift+KeyK')
    const hotkeys = useHotkeyStore()
    hotkeys.assign({ kind: 'app', id: 'next' }, k('Shift+KeyK'), k('KeyN'), { kind: 'plugin', key: 'demo/a' })
    await nextTick()
    expect(keyOf('demo', 'a')).toBeNull()
    expect(hotkeys.match({ code: 'KeyK', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false }, 'shell')).toBe('next')
  })

  it('swaps: the plugin\'s command gets the key playhound\'s action had', async () => {
    const ctx = plugin('demo')
    ctx.commands.register({ id: 'a', title: 'A', kbd: 'Shift+K', run })
    useHotkeyStore().assign({ kind: 'app', id: 'next' }, k('Shift+KeyK'), k('KeyN'), { kind: 'plugin', key: 'demo/a' }, true)
    await nextTick()
    expect(keyOf('demo', 'a')).toBe('KeyN')
  })

  it('gives a command the key the user picked, over what it asks for and over another plugin', async () => {
    const one = plugin('one')
    one.commands.register({ id: 'go', title: 'Go', kbd: 'Shift+K', run })
    const hotkeys = useHotkeyStore()
    hotkeys.setPluginPick('two/go', k('Shift+KeyK'))
    const two = plugin('two')
    expect(two.commands.register({ id: 'go', title: 'Go', kbd: 'Shift+J', run })).toBe(true)
    expect(keyOf('two', 'go')).toBe('Shift+KeyK')
    expect(keyOf('one', 'go')).toBeNull()
    // …and a key the user picked for one command is not another's to ask for
    expect(one.commands.keyFree('Shift+K')).toBe(false)
    expect(one.commands.register({ id: 'more', title: 'More', kbd: 'Shift+K', run })).toBe(false)
  })

  it('leaves a command without a key when the user took it away, and gives back what it asked for on reset', async () => {
    const ctx = plugin('demo')
    ctx.commands.register({ id: 'a', title: 'A', kbd: 'Shift+K', run })
    const hotkeys = useHotkeyStore()
    hotkeys.remove({ kind: 'plugin', key: 'demo/a' }, k('Shift+KeyK'))
    await nextTick()
    expect(keyOf('demo', 'a')).toBeNull()
    // the plugin registering it again doesn't get it back
    expect(ctx.commands.register({ id: 'a', title: 'A', kbd: 'Shift+K', run })).toBe(false)
    expect(keyOf('demo', 'a')).toBeNull()
    hotkeys.resetPluginPick('demo/a')
    await nextTick()
    expect(keyOf('demo', 'a')).toBe('Shift+KeyK')
  })

  it('runs a command on the key the user gave it, keys a plugin can\'t ask for included', async () => {
    const ctx = plugin('demo')
    const go = vi.fn()
    ctx.commands.register({ id: 'a', title: 'A', kbd: 'Shift+K', run: go })
    useHotkeyStore().setPluginPick('demo/a', k('PageDown'))
    await nextTick()
    const plugins = usePluginStore()
    expect(plugins.runShortcut(new KeyboardEvent('keydown', { code: 'PageDown' }))).toBe(true)
    expect(plugins.runShortcut(new KeyboardEvent('keydown', { code: 'KeyK', shiftKey: true }))).toBe(false)
    expect(go).toHaveBeenCalledOnce()
  })
})
