import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import EroScriptsView from '../src/components/views/EroScriptsView.vue'
import { recordDownload } from '../src/composables/useDownloaded'
import { useLibraryStore } from '../src/stores/libraryStore'

// No IndexedDB in jsdom: the topic index is empty and takes writes, saved video info comes from `metas`.
const metas = new Map<string, { url?: string }>()
vi.mock('../src/lib/idb', async (original) => {
  const real = await original<typeof import('../src/lib/idb')>()
  return {
    ...real,
    topicDb: { all: async () => [], getMany: async (ids: number[]) => ids.map(() => undefined), putMany: async () => {}, get: async () => undefined, put: async () => {} },
    videoMetaDb: { get: async (name: string) => metas.get(name), set: async () => {}, del: async () => {} },
  }
})

/** What the forum answers, by path; a missing path is a 500. */
let forum: Record<string, unknown> = {}
const topic = (id: number, extra: object = {}) => ({ id, title: `Topic ${id}`, slug: `topic-${id}`, views: 10, like_count: 2, created_at: '2026-01-01T00:00:00Z', category_id: 14, tags: [], image_url: null, ...extra })
const post = (id: number, similar: number[] = []) => ({ id, title: `Topic ${id}`, slug: `topic-${id}`, category_id: 14, post_stream: { posts: [{ id: id * 10, post_number: 1, cooked: '<p>Nothing linked.</p>' }], stream: [id * 10] }, suggested_topics: similar.map(s => topic(s)) })

function mountView() {
  const show = ref(true)
  const Other = defineComponent({ name: 'Other', render: () => h('p') })
  const wrapper = mount(defineComponent({
    setup: () => () => h(KeepAlive, null, () => (show.value ? h(EroScriptsView) : h(Other))),
  }), { attachTo: document.body, global: { directives: { tip: {}, scrollInList: {} } } })
  return { wrapper, show }
}

/** Scroll as a person does: the place, then the event the browser would send. */
function scrollTo(el: Element, top: number) {
  el.scrollTop = top
  el.dispatchEvent(new Event('scroll'))
}
/** Behind another view and back; the browser drops the place of every box taken out of the page. */
async function awayAndBack(show: { value: boolean }, boxes: Element[]) {
  show.value = false
  await nextTick()
  boxes.forEach(b => (b.scrollTop = 0))
  show.value = true
  await nextTick()
}

beforeEach(() => {
  localStorage.clear()
  metas.clear()
  setActivePinia(createPinia())
  // jsdom has no layout and so no scrollTo: it goes where it is told.
  Element.prototype.scrollTo = function (this: Element, o?: ScrollToOptions | number) {
    this.scrollTop = typeof o === 'object' ? o.top ?? 0 : 0
  } as any
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
  globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } } as any
  forum = { '/latest.json': { topic_list: { topics: [1, 2, 3].map(id => topic(id)) }, users: [] } }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = new URL(url).pathname
    const hit = Object.entries(forum).find(([p]) => path.endsWith(p))
    return hit ? new Response(JSON.stringify(hit[1]), { status: 200 }) : new Response('{}', { status: 500 })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('eroScripts view', () => {
  it('lists the forum\'s topics', async () => {
    const { wrapper } = mountView()
    await flushPromises()
    expect(wrapper.findAll('[data-topic-id]').map(c => c.attributes('data-topic-id'))).toEqual(['1', '2', '3'])
    wrapper.unmount()
  })

  it('keeps the list and the open post where they were scrolled to, behind another view', async () => {
    forum['/topic-2/2.json'] = post(2)
    const { wrapper, show } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    const list = wrapper.get('.es-scroll').element
    const sheet = wrapper.get('aside .scroll-y').element
    scrollTo(list, 900)
    scrollTo(sheet, 250)
    await awayAndBack(show, [list, sheet])
    expect(list.scrollTop).toBe(900)
    expect(sheet.scrollTop).toBe(250)
    wrapper.unmount()
  })

  it('starts another post at its top, and a list started over too', async () => {
    forum['/topic-2/2.json'] = post(2)
    forum['/topic-3/3.json'] = post(3)
    forum['/top.json'] = { topic_list: { topics: [topic(4)] }, users: [] }
    const { wrapper, show } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    scrollTo(wrapper.get('aside .scroll-y').element, 250)
    scrollTo(wrapper.get('.es-scroll').element, 900)
    await wrapper.get('[data-topic-id="3"]').trigger('click')
    await flushPromises()
    // Another list (Top), asked for while the place is still kept.
    await wrapper.findAll('button').find(b => b.text() === 'Top')!.trigger('click')
    await flushPromises()
    const boxes = [wrapper.get('.es-scroll').element, wrapper.get('aside .scroll-y').element]
    boxes.forEach(b => (b.scrollTop = 0))
    await awayAndBack(show, boxes)
    expect(boxes.map(b => b.scrollTop)).toEqual([0, 0])
    wrapper.unmount()
  })

  it('returns to where a post was left when coming back from one of its More like this', async () => {
    forum['/topic-2/2.json'] = post(2, [7])
    forum['/topic-7/7.json'] = post(7)
    const { wrapper } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    scrollTo(wrapper.get('aside .scroll-y').element, 640)
    await wrapper.findAll('aside button').find(b => b.text().includes('Topic 7'))!.trigger('click')
    await flushPromises()
    expect(wrapper.get('aside h2').text()).toBe('Topic 7')
    expect(wrapper.get('aside .scroll-y').element.scrollTop).toBe(0)
    await wrapper.get('aside [aria-label="Back to the post before"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('aside h2').text()).toBe('Topic 2')
    expect(wrapper.get('aside .scroll-y').element.scrollTop).toBe(640)
    wrapper.unmount()
  })

  it('leaves Esc alone while it is behind another view', async () => {
    forum['/topic-2/2.json'] = post(2)
    const { wrapper, show } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    show.value = false
    await nextTick()
    // The shell's panic key listens further down the same path.
    const shell = vi.fn()
    document.body.addEventListener('keydown', shell)
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(shell).toHaveBeenCalledTimes(1)
    show.value = true
    await nextTick()
    expect(wrapper.find('aside').exists()).toBe(true)
    // On screen it is the view's: the post closes and the shell does not hear it.
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(shell).toHaveBeenCalledTimes(1)
    expect(wrapper.find('aside').exists()).toBe(false)
    document.body.removeEventListener('keydown', shell)
    wrapper.unmount()
  })

  it('marks a topic whose video is in the library, and says Downloaded only when it is not', async () => {
    recordDownload(1, { phase: 'done' }, ['one.mp4'])
    recordDownload(3, { phase: 'done' }, ['gone.mp4'])
    metas.set('two.mp4', { url: 'https://discuss.eroscripts.com/t/topic-2/2' })
    const library = useLibraryStore()
    library.videos = [{ name: 'one.mp4', basename: 'one', path: 'one.mp4' }, { name: 'two.mp4', basename: 'two', path: 'two.mp4' }] as any
    const { wrapper } = mountView()
    await flushPromises()
    const marks = (id: number) => wrapper.get(`[data-topic-id="${id}"]`).text()
    // Downloaded here and still in the library: by the file's name.
    expect(marks(1)).toContain('In library')
    expect(marks(1)).not.toContain('Downloaded')
    // Linked by its saved info, read from storage without the Library view.
    expect(marks(2)).toContain('In library')
    // Downloaded once, the file is not in the open library.
    expect(marks(3)).toContain('Downloaded')
    expect(marks(3)).not.toContain('In library')
    // The filter hides what you already have, and brings it back.
    await wrapper.findAll('button').find(b => b.text() === 'Filters')!.trigger('click')
    const chip = () => wrapper.findAll('button').find(b => b.text().startsWith('Not in library'))!
    await chip().trigger('click')
    expect(wrapper.findAll('[data-topic-id]').map(c => c.attributes('data-topic-id'))).toEqual(['3'])
    await chip().trigger('click')
    expect(wrapper.findAll('[data-topic-id]')).toHaveLength(3)
    // The open post names the video and offers to play it or show it, even when the post itself does not load.
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    const sheet = wrapper.get('aside')
    expect(sheet.text()).toContain('In your library')
    expect(sheet.text()).toContain('two')
    expect(sheet.find('[aria-label="Play"]').exists()).toBe(true)
    expect(sheet.find('[aria-label="Show in library"]').exists()).toBe(true)
    expect(sheet.text()).toContain('Could not load this post')
    wrapper.unmount()
  })

  it('says so in the post when it cannot be loaded, and loads it on Retry', async () => {
    const { wrapper } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    const sheet = wrapper.get('aside')
    expect(sheet.text()).toContain('Could not load this post')
    expect(sheet.findAll('button').some(b => b.text() === 'Open the post')).toBe(true)
    forum['/topic-2/2.json'] = post(2)
    await sheet.findAll('button').find(b => b.text() === 'Retry')!.trigger('click')
    await flushPromises()
    expect(sheet.text()).not.toContain('Could not load this post')
    expect(sheet.text()).toContain('Scripts')
    wrapper.unmount()
  })
})

describe('eroScripts view, when the forum is slow or does not answer', () => {
  /** Requests that never answer, by path, until their signal stops them; the rest as the forum map says. */
  let hang: Set<string>
  let calls: { url: string, signal?: AbortSignal | null }[]
  /** What /resolve answers. */
  let resolveAnswer: () => Response
  beforeEach(() => {
    hang = new Set()
    calls = []
    resolveAnswer = () => new Response('{}', { status: 500 })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, signal: init?.signal })
      const path = new URL(url).pathname
      if ([...hang].some(p => path.endsWith(p))) {
        return new Promise<Response>((_, reject) => {
          const stop = () => reject(init?.signal?.reason ?? new DOMException('Aborted', 'AbortError'))
          if (init?.signal?.aborted)
            stop()
          init?.signal?.addEventListener('abort', stop)
        })
      }
      if (path === '/resolve')
        return resolveAnswer()
      const hit = Object.entries(forum).find(([p]) => path.endsWith(p))
      return hit ? new Response(JSON.stringify(hit[1]), { status: 200 }) : new Response('{}', { status: 500 })
    }))
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  // flushPromises keeps the real setImmediate; the clocks the view reads are faked.
  const fakeClocks = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })

  it('says it is loading a post from the start, and how long it has waited once slow, with Cancel and Retry', async () => {
    fakeClocks()
    hang.add('/topic-2/2.json')
    const { wrapper } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    const sheet = wrapper.get('aside')
    expect(sheet.get('[data-testid="es-waiting"]').text()).toContain('Loading the post…')
    expect(sheet.find('[data-testid="es-waiting-slow"]').exists()).toBe(false)
    vi.advanceTimersByTime(6000)
    await nextTick()
    expect(sheet.get('[data-testid="es-waiting-slow"]').text()).toBe('Still waiting for EroScripts… 6 s')
    // Cancel stops it and the post says so, with a Retry that asks again.
    await sheet.findAll('button').find(b => b.text() === 'Cancel')!.trigger('click')
    await flushPromises()
    expect(sheet.text()).toContain('Could not load this post')
    expect(sheet.text()).toContain('Stopped before the post came')
    expect(calls.filter(c => c.url.includes('/topic-2/2.json')).every(c => c.signal?.aborted)).toBe(true)
    hang.delete('/topic-2/2.json')
    forum['/topic-2/2.json'] = post(2)
    await sheet.findAll('button').find(b => b.text() === 'Retry')!.trigger('click')
    await flushPromises()
    expect(sheet.text()).not.toContain('Could not load this post')
    expect(sheet.text()).toContain('Scripts')
    wrapper.unmount()
  })

  it('gives up on a post the forum never answers, says why, and loads it when opened again', async () => {
    fakeClocks()
    hang.add('/topic-2/2.json')
    const { wrapper } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    vi.advanceTimersByTime(61_000)
    await flushPromises()
    const sheet = wrapper.get('aside')
    expect(sheet.text()).toContain('Could not load this post')
    expect(sheet.text()).toContain('EroScripts did not answer within a minute')
    expect(sheet.findAll('button').some(b => b.text() === 'Network settings')).toBe(true)
    // Opened again: it asks again, rather than staying on the old answer.
    hang.delete('/topic-2/2.json')
    forum['/topic-2/2.json'] = post(2)
    await wrapper.get('[data-topic-id="3"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('aside').text()).toContain('Scripts')
    wrapper.unmount()
  })

  it('says it is searching as soon as words are typed, drops a search a newer one replaces, and can be cancelled', async () => {
    fakeClocks()
    hang.add('/search.json')
    const { wrapper } = mountView()
    await flushPromises()
    const box = wrapper.get('input[placeholder="Search scripts"]')
    await box.setValue('vr')
    expect(wrapper.get('[data-testid="es-waiting"]').text()).toContain('Searching for “vr”…')
    vi.advanceTimersByTime(500)
    await flushPromises()
    expect(calls.filter(c => c.url.includes('/search.json'))).toHaveLength(1)
    await box.setValue('vr pov')
    vi.advanceTimersByTime(500)
    await flushPromises()
    const searches = calls.filter(c => c.url.includes('/search.json'))
    expect(searches).toHaveLength(2)
    expect(searches[0]!.signal?.aborted).toBe(true)
    expect(searches[1]!.signal?.aborted).toBe(false)
    expect(wrapper.get('[data-testid="es-waiting"]').text()).toContain('Searching for “vr pov”…')
    vi.advanceTimersByTime(5000)
    await nextTick()
    expect(wrapper.get('[data-testid="es-waiting-slow"]').text()).toMatch(/^Still waiting for EroScripts… \d+ s$/)
    await wrapper.get('[data-testid="es-waiting"]').findAll('button').find(b => b.text() === 'Cancel')!.trigger('click')
    await flushPromises()
    expect(searches[1]!.signal?.aborted).toBe(true)
    expect(wrapper.find('[data-testid="es-waiting"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('resolves a post\'s links two at a time in the background, and lets them go when another post opens', async () => {
    const links = (ids: string[]) => ids.map(id => `<a href="https://pixeldrain.com/u/${id}">${id}</a>`).join(' ')
    forum['/topic-2/2.json'] = { ...post(2), post_stream: { posts: [{ id: 20, post_number: 1, cooked: `<p>${links(['aaaa', 'bbbb', 'cccc', 'dddd'])}</p>` }], stream: [20] } }
    forum['/topic-3/3.json'] = { ...post(3), post_stream: { posts: [{ id: 30, post_number: 1, cooked: `<p>${links(['eeee'])}</p>` }], stream: [30] } }
    hang.add('/resolve')
    const { wrapper } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    const resolves = () => calls.filter(c => c.url.includes('/resolve?'))
    // Two of the four at once: the other connections stay free for the post, a search, the list.
    expect(resolves()).toHaveLength(2)
    await wrapper.get('[data-topic-id="3"]').trigger('click')
    await flushPromises()
    // The first post's resolves were let go, and the new post's own went out at once.
    expect(resolves().slice(0, 2).every(c => c.signal?.aborted)).toBe(true)
    expect(resolves()).toHaveLength(3)
    expect(resolves()[2]!.url).toContain(encodeURIComponent('https://pixeldrain.com/u/eeee'))
    wrapper.unmount()
  })

  it('says when a folder link\'s videos are none of the post\'s script, offers it anyway, and tags a host out of quota', async () => {
    const dl = await import('../src/composables/usePostDownload')
    dl.downloadQuotas.value = [{ host: 'mega.nz', label: 'MEGA', way: '*', until: Date.now() + 3600_000, checkAt: Date.now() + 600_000, message: null } as any]
    forum['/topic-2/2.json'] = { ...post(2), post_stream: { posts: [{ id: 20, post_number: 1, cooked: '<p><a href="/uploads/short-url/x1.funscript">NaughtyAmericaVR My Girlfriend Nicole Aniston.funscript</a> <a href="https://mega.nz/folder/AbCd1234#KeyPart_xyz">videos</a></p>' }], stream: [20] } }
    const titles = ['VRBANGERS_study_my_body_8K.mp4', 'VRBANGERS_super_blow_8K.mp4', 'VRBANGERS_euphoria_8K.mp4', 'VRBANGERS_nymph_boutique_8K.mp4']
    resolveAnswer = () => new Response(JSON.stringify({ host: 'mega', label: 'MEGA', items: titles.map((title, i) => ({ title, size: 1000 + i, sources: [{ label: 'Original', height: 0, size: 1000 + i, kind: 'file', url: `http://127.0.0.1:7071/media/k${i}` }] })) }), { status: 200 })
    const { wrapper } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    await flushPromises()
    const sheet = wrapper.get('aside')
    expect(sheet.get('[data-testid="es-link-quota"]').text()).toBe('MEGA quota')
    const none = sheet.get('[data-testid="es-link-no-script"]')
    expect(none.text()).toContain('No script of the post\'s for this video')
    await none.get('button').trigger('click')
    expect(sheet.find('[data-testid="es-link-no-script"]').exists()).toBe(false)
    dl.downloadQuotas.value = []
    await nextTick()
    expect(sheet.find('[data-testid="es-link-quota"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('tells a MEGA link it could not reach from one that is gone, and keeps its key', async () => {
    forum['/topic-2/2.json'] = { ...post(2), post_stream: { posts: [{ id: 20, post_number: 1, cooked: '<p><a href="https://mega.nz/file/AbCd1234#KeyPart_xyz">video</a></p>' }], stream: [20] } }
    resolveAnswer = () => new Response(JSON.stringify({ error: 'getaddrinfo ENOTFOUND g.api.mega.co.nz' }), { status: 502 })
    const { wrapper } = mountView()
    await flushPromises()
    await wrapper.get('[data-topic-id="2"]').trigger('click')
    await flushPromises()
    await flushPromises()
    const asked = calls.find(c => c.url.includes('/resolve?'))!
    expect(decodeURIComponent(new URL(asked.url).searchParams.get('url')!)).toBe('https://mega.nz/file/AbCd1234#KeyPart_xyz')
    const sheet = wrapper.get('aside')
    expect(sheet.get('[data-failure]').attributes('data-failure')).toBe('unreachable')
    expect(sheet.get('[data-failure]').text()).toBe('Unreachable')
    expect(sheet.text()).toContain('says nothing about the file itself')
    // A file MEGA says is gone says that.
    resolveAnswer = () => new Response(JSON.stringify({ error: 'ENOENT (-9): Object (typically, node or user) not found' }), { status: 502 })
    await sheet.findAll('button').find(b => b.text() === 'Retry')!.trigger('click')
    await flushPromises()
    expect(sheet.get('[data-failure]').text()).toBe('Gone')
    expect(sheet.text()).toContain('This file is gone from MEGA')
    wrapper.unmount()
  })
})
