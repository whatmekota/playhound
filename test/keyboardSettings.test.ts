import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import KeyboardSettings from '~/components/shell/KeyboardSettings.vue'
import ShortcutsModal from '~/components/shell/ShortcutsModal.vue'
import { chordFromString, chordToString } from '~/lib/hotkeys'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { useUiStore } from '~/stores/uiStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

const mounted: { unmount: () => void }[] = []
function settings() {
  const w = mount(KeyboardSettings, { global: { directives: { tip: {} } }, attachTo: document.body })
  mounted.push(w)
  return w
}
/** A key pressed while a key is being picked: on the focused element, as the browser sends it. */
function press(code: string, init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent('keydown', { code, key: init.key ?? code, bubbles: true, cancelable: true, ...init })
  ;(document.activeElement ?? document.body).dispatchEvent(e)
  return e
}
/** The row for a shortcut, by its label. */
function row(w: ReturnType<typeof settings>, label: string) {
  const r = w.findAll('.py-2').find(el => el.find('span').text() === label)
  if (!r)
    throw new Error(`no row ${label}`)
  return r
}
const keys = (id: Parameters<ReturnType<typeof useHotkeyStore>['keysOf']>[0]) => useHotkeyStore().keysOf(id).map(chordToString)

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  useUiStore().settingsOpen = true
})
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount())
  document.body.innerHTML = ''
})

describe('settings → keyboard', () => {
  it('changes a key: click it, press the new one', async () => {
    const w = settings()
    await row(w, 'Next video').find('.kbs-cap').trigger('click')
    expect(row(w, 'Next video').text()).toContain('Press a key')
    const e = press('KeyK', { key: 'k' })
    await nextTick()
    expect(e.defaultPrevented).toBe(true)
    expect(keys('next')).toEqual(['KeyK'])
    expect(row(w, 'Next video').find('.kbs-cap').text()).toBe('K')
  })

  it('waits past Shift for the key that goes with it', async () => {
    const w = settings()
    await row(w, 'Star current video').find('.kbs-cap').trigger('click')
    press('ShiftLeft', { key: 'Shift', shiftKey: true })
    press('KeyJ', { key: 'J', shiftKey: true })
    await nextTick()
    expect(keys('star')).toEqual(['Shift+KeyJ'])
  })

  it('offers to swap or move a key something else has', async () => {
    const w = settings()
    await row(w, 'Next video').find('.kbs-cap').trigger('click')
    press('KeyP', { key: 'p' })
    await nextTick()
    const ask = row(w, 'Next video').find('[role="alert"]')
    expect(ask.text()).toContain('Previous video')
    expect(keys('next')).toEqual(['KeyN']) // nothing changes until asked
    await ask.findAll('button').find(b => b.text().startsWith('Swap'))!.trigger('click')
    expect(keys('next')).toEqual(['KeyP'])
    expect(keys('prev')).toEqual(['KeyN'])
  })

  it('moves it here, leaving the other without', async () => {
    const w = settings()
    await row(w, 'Random scripted video').find('.kbs-add').trigger('click')
    press('KeyP', { key: 'p' })
    await nextTick()
    const ask = row(w, 'Random scripted video').find('[role="alert"]')
    expect(ask.text()).not.toContain('Swap') // nothing was replaced, so nothing to give back
    await ask.findAll('button').find(b => b.text() === 'Move it here')!.trigger('click')
    expect(keys('random')).toEqual(['KeyR', 'KeyP'])
    expect(keys('prev')).toEqual([])
  })

  it('gives panic a key with Shift and without, taking both from whatever had them', async () => {
    const w = settings()
    const label = 'Panic — stop everything and cover the screen; again to resume'
    await row(w, label).find('.kbs-cap').trigger('click')
    press('KeyS', { key: 's' })
    await nextTick()
    const ask = row(w, label).find('[role="alert"]')
    expect(ask.text()).toContain('Star current video')
    expect(ask.text()).toContain('Shuffle on / off')
    expect(ask.text()).not.toContain('Swap')
    await ask.findAll('button').find(b => b.text() === 'Move it here')!.trigger('click')
    expect(keys('panic')).toEqual(['KeyS'])
    expect(keys('star')).toEqual([])
    expect(keys('shuffle')).toEqual([])
    expect(useHotkeyStore().match({ code: 'KeyS', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false }, 'shell')).toBe('panic')
  })

  it('says why a key can\'t be had, and keeps the old one', async () => {
    const w = settings()
    await row(w, 'Next video').find('.kbs-cap').trigger('click')
    press('KeyC', { key: 'c', ctrlKey: true })
    await nextTick()
    expect(row(w, 'Next video').text()).toContain('the browser’s')
    expect(keys('next')).toEqual(['KeyN'])
  })

  it('cancels on Esc, which goes no further: Settings stays open and nothing panics', async () => {
    const w = settings()
    const elsewhere = vi.fn()
    document.addEventListener('keydown', elsewhere, true)
    await row(w, 'Next video').find('.kbs-cap').trigger('click')
    press('Escape', { key: 'Escape' })
    document.removeEventListener('keydown', elsewhere, true)
    await nextTick()
    expect(elsewhere).not.toHaveBeenCalled()
    expect(keys('next')).toEqual(['KeyN'])
    expect(row(w, 'Next video').text()).not.toContain('Press a key')
  })

  it('keeps Esc on panic, whatever happens to its other keys', async () => {
    const w = settings()
    const panic = row(w, 'Panic — stop everything and cover the screen; again to resume')
    expect(panic.find('.kbs-fixed').text()).toContain('Esc')
    await panic.find('.kbs-x').trigger('click')
    expect(keys('panic')).toEqual([])
    expect(row(w, 'Panic — stop everything and cover the screen; again to resume').find('.kbs-fixed').exists()).toBe(true)
  })

  it('puts a row back, and everything back', async () => {
    const hotkeys = useHotkeyStore()
    hotkeys.setKeys('next', [chordFromString('KeyK')!])
    hotkeys.setKeys('came', [chordFromString('KeyJ')!])
    const w = settings()
    await row(w, 'Next video').find('button[aria-label="Back to N"]').trigger('click')
    expect(keys('next')).toEqual(['KeyN'])
    const all = w.findAll('button').find(b => b.text() === 'Reset all keys')!
    await all.trigger('click')
    await w.findAll('button').find(b => b.text() === 'Reset all')!.trigger('click')
    expect(keys('came')).toEqual(['KeyC'])
    expect(hotkeys.prefs.app).toEqual({})
  })
})

describe('the list of shortcuts', () => {
  it('shows the keys in use, not the defaults', async () => {
    useHotkeyStore().setKeys('next', [chordFromString('PageDown')!])
    useHotkeyStore().setKeys('came', [])
    useUiStore().shortcutsOpen = true
    mounted.push(mount(ShortcutsModal, { global: { directives: { tip: {} } }, attachTo: document.body }))
    await nextTick()
    // The keys of a row: one line per way to do it, each of keycaps and joiners.
    const words = (el: Element): string => (el.children.length ? [...el.children].map(words).filter(Boolean).join(' ') : el.textContent!.trim())
    const rows = [...document.body.querySelectorAll('.py-1\\.5')].map(r => `${r.children[0].textContent} ${words(r.children[1])}`)
    expect(rows).toContain('Next video PgDn')
    expect(rows).toContain('I came — mark it on this video No key')
    expect(rows).toContain('Panic — stop everything and cover the screen; again to resume Esc or `')
    // A mouse gesture is said in words, not drawn as a key; in a combo only its word is.
    const row = (label: string) => [...document.body.querySelectorAll('.py-1\\.5')].find(r => r.children[0].textContent === label)!
    const seek = row('Seek 10 seconds (keep clicking to skip more)')
    expect(seek.querySelectorAll('kbd').length).toBe(0)
    expect(seek.children[1].textContent).toContain('Double-click left / right')
    expect([...row('Add a point to the selection, or take it out').querySelectorAll('kbd')].map(k => k.textContent!.trim())).toEqual(['Shift', 'Ctrl'])
    // Each way to do it is its own line that does not break.
    expect([...row('Redo').children[1].children].map(words)).toEqual(['Ctrl + Shift + Z', 'or Ctrl + Y'])
    expect([...row('Redo').children[1].children].every(l => l.classList.contains('whitespace-nowrap'))).toBe(true)
  })
})
