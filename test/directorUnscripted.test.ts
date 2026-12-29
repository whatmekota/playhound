import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('the director and videos without a script', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
    setActivePinia(createPinia())
  })

  it('takes them in only when asked to, by their share, and never while a programme steers', async () => {
    const { useAutoDirector } = await import('~/composables/useAutoDirector')
    const { useLibraryStore } = await import('~/stores/libraryStore')
    const library = useLibraryStore()
    const all = ['s1', 's2', 'u1', 'u2'].map(n => ({ name: `${n}.mp4`, hasScript: n[0] === 's', scriptMatches: [] }))
    vi.spyOn(library, 'videos', 'get').mockReturnValue(all as any)
    const d = useAutoDirector()
    await new Promise(r => setTimeout(r, 0))
    d.summaries.value = Object.fromEntries(['s1.mp4', 's2.mp4'].map(n => [n, { meanSpeed: 1, meanSpm: 60, peakSpeed: 2, durationMs: 1000, actionCount: 10 }]))
    const share = () => Array.from({ length: 400 }, () => d.pickNext()!).filter(v => !v.hasScript).length / 400
    expect(share()).toBe(0)
    d.unscripted.value = true
    expect(share()).toBeGreaterThan(0.35)
    expect(share()).toBeLessThan(0.65)
    d.steer.value = 0.5
    expect(share()).toBe(0)
    d.steer.value = null
    // Nothing analysed at all: still something to play.
    d.summaries.value = {}
    expect(share()).toBe(1)
  })
})
