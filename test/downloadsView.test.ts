import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

vi.mock('~/stores/libraryStore', () => ({ useLibraryStore: () => ({ writableFolder: async () => null, rescan: async () => {} }) }))
vi.mock('~/lib/idb', () => ({
  handleDb: { get: async () => undefined, set: async () => {}, del: async () => {} },
  videoMetaDb: { get: async () => undefined, set: async () => {} },
}))

let dl: typeof import('~/composables/usePostDownload')

beforeEach(async () => {
  localStorage.clear()
  vi.resetModules()
  setActivePinia(createPinia())
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
  dl = await import('~/composables/usePostDownload')
})

/** A job as usePostDownload lists it, without running anything. */
function job(key: string, extra: object) {
  return reactive({
    key,
    title: `Video ${key}`,
    folder: 'Saved',
    phase: 'video',
    received: 0,
    total: null,
    written: 0,
    resumedFrom: 0,
    speed: 0,
    threads: [],
    pieces: [],
    ranges: true,
    route: null,
    resumable: false,
    startedAt: 1,
    activeMs: 0,
    cancel: () => {},
    pause: () => {},
    ...extra,
  }) as any
}

async function view() {
  const DownloadsView = (await import('~/components/views/DownloadsView.vue')).default
  return mount(DownloadsView, { attachTo: document.body, global: { directives: { tip: {} } } })
}

describe('the Downloads page', () => {
  it('says what it is for when there is nothing yet, with the settings in a sidebar that hides', async () => {
    const w = await view()
    expect(w.text()).toContain('No downloads')
    expect(w.find('[data-testid="downloads-sidebar"]').exists()).toBe(true)
    expect(w.text()).toContain('Per download')
    expect(w.text()).toContain('At the same time')
    expect(w.text()).toContain('Speed limit')
    expect(w.text()).toContain('Route')
    await w.find('[data-testid="downloads-settings-toggle"]').trigger('click')
    expect(w.find('[data-testid="downloads-sidebar"]').exists()).toBe(false)
    await w.find('[data-testid="downloads-settings-toggle"]').trigger('click')
    expect(w.find('[data-testid="downloads-sidebar"]').exists()).toBe(true)
    w.unmount()
  })

  it('shows a running download connection by connection, with its pieces', async () => {
    const MiB = 1024 * 1024
    dl.downloads.set('a', job('a', {
      received: 30 * MiB,
      total: 100 * MiB,
      speed: 6 * MiB,
      threads: [
        { id: 0, state: 'receiving', start: 0, end: 10 * MiB - 1, received: 6 * MiB, speed: 3 * MiB, route: 'direct', attempt: 1 },
        { id: 1, state: 'retrying', start: 10 * MiB, end: 20 * MiB - 1, received: MiB, speed: 0, route: null, attempt: 2, error: 'network error' },
        { id: 2, state: 'idle', start: 0, end: null, received: 0, speed: 0, route: null, attempt: 0 },
      ],
      pieces: [
        { start: 0, end: 10 * MiB - 1, received: 6 * MiB, state: 'active' },
        { start: 10 * MiB, end: 20 * MiB - 1, received: MiB, state: 'active' },
        { start: 20 * MiB, end: 100 * MiB - 1, received: 0, state: 'pending' },
      ],
    }))
    const w = await view()
    expect(w.text()).toContain('30 MB of 100 MB')
    expect(w.text()).toContain('30%')
    expect(w.text()).toContain('6.0 MB/s')
    // The connections are folded under one line, which says one is struggling.
    expect(w.find('[data-testid="download-threads"]').exists()).toBe(false)
    const toggle = w.find('[data-testid="download-details-toggle"]')
    expect(toggle.text()).toContain('1 of 3 connections receiving')
    expect(toggle.text()).toContain('1 trying again')
    await toggle.trigger('click')
    const rows = w.findAll('[data-testid="download-threads"] [data-state]')
    expect(rows.map(r => r.attributes('data-state'))).toEqual(['receiving', 'retrying', 'idle'])
    expect(rows[1].text()).toContain('Trying again (try 2): network error')
    expect(w.find('[data-testid="download-pieces"]').exists()).toBe(true)
    const running = w.find('[data-testid="downloads-total-running"]').text()
    expect(running).toContain('1')
    expect(running).toContain('6.0 MB/s')
    w.unmount()
  })

  it('offers Resume for a paused one and a failed one that kept what came', async () => {
    dl.downloads.set('p', job('p', { phase: 'paused', written: 5 * 1024 * 1024, total: 20 * 1024 * 1024, resumable: true, endedAt: 3 }))
    dl.downloads.set('f', job('f', { phase: 'error', error: 'The video answered HTTP 410', written: 1024 * 1024, total: 20 * 1024 * 1024, resumable: true, endedAt: 2 }))
    dl.downloads.set('x', job('x', { phase: 'error', error: 'The video answered HTTP 500', endedAt: 1 }))
    const w = await view()
    const cards = w.findAll('[data-testid="downloads-stopped"] article')
    expect(cards.map(c => c.attributes('data-phase'))).toEqual(['paused', 'error', 'error'])
    expect(cards[0].text()).toContain('Paused at 5 MB of 20 MB')
    expect(cards[0].text()).toContain('Resume')
    expect(cards[1].text()).toContain('1 MB kept: Resume goes on from there')
    expect(cards[1].text()).toContain('Start over')
    expect(cards[2].text()).not.toContain('Resume')
    expect(cards[2].text()).toContain('Retry')
    w.unmount()
  })

  it('holds the queue with Pause downloads, which is not Pause all, and offers Retry all for the failed ones', async () => {
    const prefs = await import('~/composables/useDownloadPrefs')
    dl.downloads.set('a', job('a', { phase: 'error', error: 'The video answered HTTP 502', resumable: true, endedAt: 2 }))
    dl.downloads.set('b', job('b', { phase: 'error', error: 'gone', endedAt: 3 }))
    dl.downloads.set('c', job('c', { phase: 'paused', resumable: true, endedAt: 1 }))
    const w = await view()
    expect(w.find('[data-testid="downloads-retry-all"]').text()).toBe('Retry all (2)')
    expect(w.find('[data-testid="downloads-held"]').exists()).toBe(false)
    await w.find('[data-testid="downloads-hold"]').trigger('click')
    expect(prefs.downloadPrefs.value.paused).toBe(true)
    expect(w.find('[data-testid="downloads-held"]').text()).toContain('Downloads are paused')
    // Each keeps its own state: the paused one is still paused, the failed ones still failed.
    expect(dl.downloads.get('c')?.phase).toBe('paused')
    expect(dl.downloads.get('a')?.phase).toBe('error')
    expect(w.find('[data-testid="downloads-hold"]').text()).toBe('Go on')
    await w.find('[data-testid="downloads-hold"]').trigger('click')
    expect(prefs.downloadPrefs.value.paused).toBe(false)
    expect(w.find('[data-testid="downloads-held"]').exists()).toBe(false)
    w.unmount()
  })

  it('counts what is left in the queue and what finished, until the finished ones are cleared', async () => {
    dl.downloads.set('q1', job('q1', { phase: 'queued', queuePosition: 1 }))
    dl.downloads.set('q2', job('q2', { phase: 'queued', queuePosition: 2 }))
    dl.downloads.set('f', job('f', { phase: 'error', error: 'The video answered HTTP 500', endedAt: 1 }))
    dl.downloads.set('d1', job('d1', { phase: 'done', total: 10 * 1024 * 1024, saved: 'Video d1.mp4', endedAt: 4 }))
    dl.downloads.set('d2', job('d2', { phase: 'done', total: 10 * 1024 * 1024, saved: 'Video d2_180_LR.mp4', endedAt: 5 }))
    const w = await view()
    const queue = w.find('[data-testid="downloads-total-queue"]').text()
    expect(queue).toContain('3')
    expect(queue).toContain('2 waiting · 1 failed')
    expect(w.find('[data-testid="downloads-total-done"]').text()).toContain('2')
    expect(w.find('[data-testid="downloads-done"]').text()).toContain('Video d2_180_LR.mp4')
    // A list folds, and stays folded.
    await w.find('[data-testid="downloads-fold-queued"]').trigger('click')
    expect(w.find('[data-testid="downloads-queued"] article').exists()).toBe(false)
    expect(localStorage.getItem('ph:downloads.folded')).toContain('queued')
    await w.find('[data-testid="downloads-clear"]').trigger('click')
    expect(w.find('[data-testid="downloads-total-done"]').text()).toContain('0')
    expect(w.find('[data-testid="downloads-done"]').exists()).toBe(false)
    w.unmount()
  })

  it('tags each waiting download held by a quota in color, and counts them on the list\'s header', async () => {
    const at = Date.now() + 40 * 60_000
    dl.downloads.set('m1', job('m1', { phase: 'queued', queuePosition: 1, waitUntil: at, waitFor: 'MEGA' }))
    dl.downloads.set('m2', job('m2', { phase: 'queued', queuePosition: 2, waitUntil: at, waitFor: 'MEGA' }))
    dl.downloads.set('g', job('g', { phase: 'queued', queuePosition: 3 }))
    dl.downloadQuotas.value = [{ host: 'mega.nz', label: 'MEGA', way: '*', until: at + 3600_000, checkAt: at, message: null } as any]
    const w = await view()
    const rows = w.findAll('[data-testid="downloads-queued"] article')
    expect(rows).toHaveLength(3)
    expect(rows[0].find('[data-testid="download-quota-tag"]').text()).toBe('MEGA quota')
    expect(rows[1].find('[data-testid="download-quota-tag"]').exists()).toBe(true)
    // One only waiting its turn has no tag.
    expect(rows[2].find('[data-testid="download-quota-tag"]').exists()).toBe(false)
    expect(w.find('[data-testid="downloads-quota-held"]').text()).toContain('2 held by quota')
    // Not the paused banner's: that one is for Pause downloads.
    expect(w.find('[data-testid="downloads-held"]').exists()).toBe(false)
    w.unmount()
  })

  it('says all are held when every waiting one waits for a quota', async () => {
    const at = Date.now() + 10 * 60_000
    dl.downloads.set('m1', job('m1', { phase: 'queued', queuePosition: 1, waitUntil: at, waitFor: 'MEGA' }))
    const w = await view()
    expect(w.find('[data-testid="downloads-quota-held"]').text()).toContain('all held by quota')
    w.unmount()
  })

  it('changes how downloads go from the settings', async () => {
    const prefs = await import('~/composables/useDownloadPrefs')
    const w = await view()
    const segments = w.findAll('[role="radiogroup"]')
    await segments[0].findAll('button').at(5)!.trigger('click')
    expect(prefs.downloadPrefs.value.threads).toBe(6)
    await segments[1].findAll('button').at(0)!.trigger('click')
    expect(prefs.downloadPrefs.value.maxActive).toBe(1)
    w.unmount()
  })

  it('offers the routes Settings → Network has on, for all downloads and for a running one of its own', async () => {
    const routes = [{ id: 'direct', label: 'Direct', ok: true }, { id: 'p1', label: 'Proxy 1', ok: null }]
    vi.stubGlobal('fetch', async (url: string) => String(url).endsWith('/routes')
      ? new Response(JSON.stringify({ routes }))
      : new Response('{}', { status: 404 }))
    try {
      const prefs = await import('~/composables/useDownloadPrefs')
      dl.downloads.set('a', job('a', { background: true, route: 'Direct, the fastest at the start (6.0 MB/s; Proxy 1 1.0 MB/s)', routeId: 'direct', routePick: null }))
      const w = await view()
      await vi.waitFor(() => expect(w.find('[data-testid="downloads-route"]').exists()).toBe(true))
      const options = w.find('[data-testid="downloads-route"]').findAll('option').map(o => o.text())
      expect(options).toEqual(['Automatic: the fastest when it starts', 'Only Direct', 'Only Proxy 1', 'Every route at once'])
      ;(w.find('[data-testid="downloads-route"] select').element as HTMLSelectElement).selectedIndex = 2
      await w.find('[data-testid="downloads-route"] select').trigger('change')
      expect(prefs.downloadPrefs.value.route).toBe('via:p1')

      // The running one says how its route was picked, and can have its own.
      expect(w.find('[data-testid="download-route"]').text()).toContain('Direct, the fastest at the start')
      const pick = w.find('[data-testid="download-route-pick"] select')
      expect(pick.findAll('option').map(o => o.text())).toEqual(['Same as the others (Proxy 1)', 'Automatic: the fastest when it starts', 'Only Direct', 'Only Proxy 1', 'Every route at once'])
      w.unmount()
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})
