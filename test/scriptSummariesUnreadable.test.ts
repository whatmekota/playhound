import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

/**
 * Scripts that won't analyse are remembered between sessions, so "Analyse
 * all scripts (2)" doesn't come back after every start with nothing to do,
 * and Analyse all says which ones couldn't be read.
 */

const file = (name: string, size = 100, lastModified = 1) => ({ name, size, lastModified }) as File
const entry = (name: string, scriptFiles: File[]) => ({ name, hasScript: true, scriptFiles }) as any

const videos = ref<any[]>([])
const summaries = ref<Record<string, unknown>>({})
const toasts: { kind: string, message: string, detail?: string }[] = []

vi.mock('~/stores/libraryStore', () => ({ useLibraryStore: () => ({ get videos() { return videos.value } }) }))
vi.mock('~/composables/useAutoDirector', () => ({
  useAutoDirector: () => ({
    summaries,
    // Only "good" reads; the sweep goes through everything.
    summarise: async (e: { name: string }) => (e.name === 'good' ? { stub: true } : null),
    sweep: async () => {
      for (const v of videos.value) {
        if (v.name === 'good')
          summaries.value = { ...summaries.value, good: { stub: true } }
      }
    },
    sweeping: ref(false),
    sweepDone: ref(0),
    sweepTotal: ref(0),
    cancelSweep: () => {},
  }),
}))
vi.mock('~/lib/idb', () => ({ summaryDb: { get: async () => undefined, set: async () => {} } }))
vi.mock('~/lib/thumbs', () => ({ whenIdle: async () => {} }))
vi.mock('~/composables/useToast', () => {
  const t: any = (message: string, o: any = {}) => toasts.push({ kind: o.kind ?? 'info', message, detail: o.detail })
  t.success = (message: string, o: any = {}) => toasts.push({ kind: 'success', message, detail: o.detail })
  t.warn = (message: string, o: any = {}) => toasts.push({ kind: 'warn', message, detail: o.detail })
  return { toast: t }
})

async function fresh() {
  // A new start: the in-memory list is gone, what's saved stays.
  vi.resetModules()
  const { useScriptSummaries } = await import('~/components/library/useScriptSummaries')
  return useScriptSummaries()
}

describe('scripts that would not analyse', () => {
  beforeEach(() => {
    localStorage.clear()
    summaries.value = {}
    toasts.length = 0
    videos.value = [entry('good', [file('good.funscript')]), entry('broken', [file('broken.funscript')]), entry('empty', [file('empty.funscript', 2)])]
  })

  it('stay out of the count after a restart, and Analyse all names them', async () => {
    const s = await fresh()
    expect(s.coverage.value).toEqual({ done: 0, total: 3 })
    await s.analyseAll()
    expect(s.coverage.value).toEqual({ done: 1, total: 1 })
    const warn = toasts.find(t => t.kind === 'warn')!
    expect(warn.message).toBe('2 scripts couldn\'t be read')
    expect(warn.detail).toContain('broken')
    expect(warn.detail).toContain('empty')

    // Restart: the two broken ones aren't offered again.
    summaries.value = { good: { stub: true } }
    const again = await fresh()
    expect(again.coverage.value).toEqual({ done: 1, total: 1 })
  })

  it('a script that changed since is tried again', async () => {
    const s = await fresh()
    await s.analyseAll()
    summaries.value = { good: { stub: true } }
    videos.value = [videos.value[0], entry('broken', [file('broken.funscript', 180, 2)]), videos.value[2]]
    const again = await fresh()
    expect(again.coverage.value).toEqual({ done: 1, total: 2 })
  })
})
