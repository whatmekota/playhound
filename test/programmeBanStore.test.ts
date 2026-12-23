import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { KEYS } from '~/lib/persist'
import { useProgrammeBanStore } from '~/stores/programmeBanStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, all: async () => ({}), keys: async () => [], getList: async () => undefined, setList: async () => {} }
  return { ...real, videoMetaDb: none, thumbDb: none, summaryDb: none, metaDb: none, handleDb: none, pluginDb: none }
})

describe('the never-use list, kept', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('keeps videos and stretches across a reload', async () => {
    const bans = useProgrammeBanStore()
    expect(bans.empty).toBe(true)
    bans.banVideo('a.mp4')
    bans.banRange('b.mp4', 10, 20, 'Intro')
    expect(bans.count).toEqual({ videos: 1, ranges: 1 })
    expect(bans.isBanned('a.mp4')).toBe(true)
    expect(bans.isBanned('b.mp4')).toBe(false)

    await nextTick()
    const kept = JSON.parse(localStorage.getItem(KEYS.programmeBans.key)!)
    expect(kept.videos.map((v: { video: string }) => v.video)).toEqual(['a.mp4'])
    expect(kept.ranges[0]).toMatchObject({ video: 'b.mp4', start: 10, end: 20, label: 'Intro' })
    setActivePinia(createPinia())
    const again = useProgrammeBanStore()
    expect(again.count).toEqual({ videos: 1, ranges: 1 })
    expect(again.isBanned('a.mp4')).toBe(true)
  })

  it('starts clean from a broken copy', () => {
    localStorage.setItem(KEYS.programmeBans.key, '{"videos":"x","ranges":[{"video":"a.mp4","start":5,"end":1}]}')
    const bans = useProgrammeBanStore()
    expect(bans.empty).toBe(true)
    bans.banVideo('a.mp4')
    expect(bans.count.videos).toBe(1)
  })

  it('takes a ban back exactly', () => {
    const bans = useProgrammeBanStore()
    bans.banRange('a.mp4', 10, 20, 'Intro')
    const before = JSON.stringify(bans.bans)
    // A stretch that swallows the intro: undo brings the intro back as it was.
    const wide = bans.banRange('a.mp4', 15, 60, 'Long')!
    expect(bans.bans.ranges.map(r => [r.start, r.end])).toEqual([[10, 60]])
    bans.undo(wide)
    expect(JSON.stringify(bans.bans)).toBe(before)
    // The whole video covers its stretches; undo gives them back.
    const whole = bans.banVideo('a.mp4')!
    expect(bans.count).toEqual({ videos: 1, ranges: 0 })
    bans.undo(whole)
    expect(JSON.stringify(bans.bans)).toBe(before)
    // Nothing to take back when nothing changed.
    expect(bans.banRange('a.mp4', 12, 18, '')).toBeNull()
    bans.banVideo('a.mp4')
    expect(bans.banVideo('a.mp4')).toBeNull()
  })

  it('clears, and puts the lot back', () => {
    const bans = useProgrammeBanStore()
    bans.banVideo('a.mp4')
    bans.banRange('b.mp4', 10, 20, 'Intro')
    const before = JSON.stringify(bans.bans)
    const was = bans.clear()
    expect(bans.empty).toBe(true)
    bans.restore(was)
    expect(JSON.stringify(bans.bans)).toBe(before)
  })

  it('goes with a video renamed on disk', async () => {
    const { carryVideoData } = await import('~/stores/videoRename')
    const bans = useProgrammeBanStore()
    bans.banVideo('old.mp4')
    bans.banRange('part.mp4', 10, 20, 'Intro')
    await carryVideoData('old.mp4', 'new name.mp4')
    await carryVideoData('part.mp4', 'part 2.mp4')
    expect(bans.isBanned('new name.mp4')).toBe(true)
    expect(bans.isBanned('old.mp4')).toBe(false)
    expect(bans.bans.ranges.map(r => [r.video, r.start, r.end, r.label])).toEqual([['part 2.mp4', 10, 20, 'Intro']])
  })
})
