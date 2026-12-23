import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { PERSIST_MS, useUiStore } from '~/stores/uiStore'

const KEY = 'ph:ui.shell'
const saved = () => JSON.parse(localStorage.getItem(KEY) ?? 'null')

describe('uiStore: the shell state is saved once it rests', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
    setActivePinia(createPinia())
  })
  afterEach(() => vi.useRealTimers())

  it('a drawer being dragged is one write, with the last width', async () => {
    const ui = useUiStore()
    const set = vi.spyOn(Storage.prototype, 'setItem')
    for (const w of [300, 320, 340, 360, 380]) {
      ui.drawerWidth = w
      await nextTick()
      vi.advanceTimersByTime(16)
    }
    expect(set).not.toHaveBeenCalled()
    vi.advanceTimersByTime(PERSIST_MS)
    expect(set).toHaveBeenCalledTimes(1)
    expect(saved().drawerWidth).toBe(380)
    set.mockRestore()
  })

  it('leaving the page writes what was waiting', async () => {
    const ui = useUiStore()
    ui.openView('library')
    ui.openInspector('device')
    await nextTick()
    expect(saved()).toBeNull()
    window.dispatchEvent(new Event('pagehide'))
    expect(saved()).toMatchObject({ view: 'library', inspector: 'device' })
  })

  it('leaving with nothing changed writes nothing', () => {
    useUiStore()
    window.dispatchEvent(new Event('pagehide'))
    expect(saved()).toBeNull()
  })

  it('remembers which tools are left off the rail', async () => {
    const ui = useUiStore()
    ui.setRailHidden('headset', true)
    ui.setRailHidden('headset', true)
    ui.setRailHidden('face', true)
    ui.setRailHidden('face', false)
    expect(ui.railHidden).toEqual(['headset'])
    await nextTick()
    vi.advanceTimersByTime(PERSIST_MS)
    expect(saved().railHidden).toEqual(['headset'])
    setActivePinia(createPinia())
    expect(useUiStore().railHidden).toEqual(['headset'])
  })

  it('reads a saved state without the list, or with rubbish in it', () => {
    localStorage.setItem(KEY, JSON.stringify({ view: 'library' }))
    expect(useUiStore().railHidden).toEqual([])
    localStorage.setItem(KEY, JSON.stringify({ railHidden: ['face', 3, null, 'face'] }))
    setActivePinia(createPinia())
    expect(useUiStore().railHidden).toEqual(['face'])
  })

  it('comes back as it was saved', async () => {
    const ui = useUiStore()
    ui.openView('playlists')
    ui.toggleFloating('emulator')
    await nextTick()
    vi.advanceTimersByTime(PERSIST_MS)
    setActivePinia(createPinia())
    const again = useUiStore()
    expect(again.view).toBe('playlists')
    expect(again.isFloatingOpen('emulator')).toBe(true)
  })
})
