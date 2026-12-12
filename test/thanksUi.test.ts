import type { VideoEntry } from '../src/stores/libraryStore'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ThanksButtons from '../src/components/thanks/ThanksButtons.vue'
import ThanksNudge from '../src/components/thanks/ThanksNudge.vue'
import { forumLikes, sessionCookie } from '../src/composables/useForumSession'
import { useThanksNudgesOn } from '../src/composables/useThanksNudges'
import { resetThreads } from '../src/composables/useThreadThanks'
import { resetForumWriteBudget } from '../src/lib/eroscripts'
import { KEYS } from '../src/lib/persist'
import { useLibraryStore } from '../src/stores/libraryStore'
import { useStatsStore } from '../src/stores/statsStore'

const PROXY = 'http://localhost:7071'
const THREAD = { id: 42, slug: 'a-script' }
const URL_OF = 'https://discuss.eroscripts.com/t/a-script/42'

function topicJson(liked = false) {
  return {
    id: 42,
    title: 'A Script',
    slug: 'a-script',
    highest_post_number: 9,
    details: { created_by: { username: 'maker' } },
    post_stream: { posts: [{ id: 700, username: 'maker', reactions: [{ id: 'heart', count: 5 }], current_user_reaction: liked ? { id: 'heart', can_undo: true } : null }] },
  }
}

function fakeForum() {
  const seen: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.slice(PROXY.length)
    seen.push(`${init.method ?? 'GET'} ${path}`)
    if (path === '/t/42.json')
      return Response.json(topicJson())
    if (path === '/session/csrf.json')
      return Response.json({ csrf: 'tok' })
    if (path === '/discourse-reactions/posts/700/custom-reactions/heart/toggle.json')
      return Response.json({ id: 700, reactions: [{ id: 'heart', count: 6 }], current_user_reaction: { id: 'heart', can_undo: true } })
    return new Response('', { status: 404 })
  }))
  return seen
}

const mountOpts = { global: { directives: { tip: {} } } }

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  resetThreads()
  resetForumWriteBudget()
  forumLikes.states.clear()
})
afterEach(() => {
  vi.unstubAllGlobals()
  sessionCookie.value = ''
})

describe('the like and Say thanks buttons', () => {
  it('signed in, shows the thread’s like state and likes it with one click', async () => {
    sessionCookie.value = '_t=abc'
    const seen = fakeForum()
    const w = mount(ThanksButtons, { props: { thread: THREAD, creator: 'maker' }, ...mountOpts })
    await flushPromises()
    expect(w.get('[data-testid="thanks-like"]').text()).toBe('Like · 5')
    await w.get('[data-testid="thanks-like"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="thanks-like"]').text()).toBe('Liked · 6')
    expect(seen).toEqual(['GET /t/42.json', 'GET /session/csrf.json', 'PUT /discourse-reactions/posts/700/custom-reactions/heart/toggle.json'])
    expect(w.emitted('acted')).toEqual([['like']])
  })

  it('signed out, reads and sends nothing, even when clicked', async () => {
    const seen = fakeForum()
    const w = mount(ThanksButtons, { props: { thread: THREAD }, ...mountOpts })
    await flushPromises()
    await w.get('[data-testid="thanks-like"]').trigger('click')
    await flushPromises()
    expect(seen).toEqual([])
    expect(w.emitted('acted')).toBeUndefined()
  })

  it('say thanks opens the end of the thread', async () => {
    fakeForum()
    const open = vi.fn()
    vi.stubGlobal('open', open)
    const w = mount(ThanksButtons, { props: { thread: THREAD }, ...mountOpts })
    await w.get('[data-testid="thanks-say"]').trigger('click')
    await flushPromises()
    expect(open).toHaveBeenCalledWith('https://discuss.eroscripts.com/t/a-script/42/last', '_blank', 'noopener')
  })
})

describe('the suggestion on Stats', () => {
  function seed() {
    const library = useLibraryStore()
    library.videos = [{ name: 'a.mp4', basename: 'a.mp4', path: 'a.mp4', kind: 'video', scriptMeta: { url: URL_OF, creator: 'maker' } }] as unknown as VideoEntry[]
    useStatsStore().stats = { 'a.mp4': { videoName: 'a.mp4', totalPlays: 3, totalWatchedMs: 40 * 60_000, finishEvents: [], lastPlayedAt: Date.now() } }
  }

  it('suggests a much watched video with a thread, and once put away it stays away', async () => {
    fakeForum()
    seed()
    const w = mount(ThanksNudge, mountOpts)
    await flushPromises()
    expect(w.get('[data-testid="thanks-nudge"]').text()).toContain('You have watched a for 40m over 3 plays.')
    await w.get('[data-testid="thanks-nudge-close"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="thanks-nudge"]').exists()).toBe(false)
    expect(JSON.parse(localStorage.getItem(KEYS.thanksNudges.key)!).done).toEqual(['most-watched:a.mp4'])
    expect(mount(ThanksNudge, mountOpts).find('[data-testid="thanks-nudge"]').exists()).toBe(false)
  })

  it('shows nothing with suggestions turned off', async () => {
    fakeForum()
    seed()
    useThanksNudgesOn().value = false
    const w = mount(ThanksNudge, mountOpts)
    await flushPromises()
    expect(w.find('[data-testid="thanks-nudge"]').exists()).toBe(false)
    useThanksNudgesOn().value = true
  })
})
