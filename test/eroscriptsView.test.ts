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
