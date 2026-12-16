import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'
import { bindStageTransport, useStageTransport } from '~/composables/useStageTransport'
import { useUiStore } from '~/stores/uiStore'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})

it('only the viewer on stage owns the dock, including after replacement', () => {
  const ui = useUiStore()
  const dock = useStageTransport()
  const controls = { title: 'Image PMV', playing: false, previous: vi.fn(), next: vi.fn(), toggle: vi.fn(), fullscreen: vi.fn(), volume: vi.fn(), mark: () => null }
  const first = bindStageTransport('gallery', controls)
  expect(dock.value).toBeNull()
  ui.openPluginView('gallery')
  expect(dock.value?.playing).toBe(false)
  controls.playing = true
  first.refresh()
  expect(dock.value?.playing).toBe(true)
  ui.openPluginView('browser')
  expect(dock.value).toBeNull()
  const second = bindStageTransport('browser', { ...controls, title: 'Browser' })
  first.release()
  expect(dock.value?.title).toBe('Browser')
  ui.openView('player')
  expect(dock.value).toBeNull()
  second.release()
  ui.openPluginView('browser')
  expect(dock.value).toBeNull()
})
