import type { VideoEntry } from '~/stores/libraryStore'
import { createPinia, setActivePinia } from 'pinia'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { cascadeOnWall, fitToWall } from '~/composables/wallGeometry'
import { KEYS } from '~/lib/persist'
import { useMediaWallStore } from '~/stores/mediaWall'
import { useSlideshowStore } from '~/stores/slideshow'

// Library videos added to the wall and the slideshow from the library's menu
// go the way their own "Add from library" does: by path, so they outlast a restart.

let n = 0
function entry(name: string, over: Partial<VideoEntry> = {}): VideoEntry {
  return {
    name,
    basename: name.replace(/\.\w+$/, ''),
    path: `Videos/${name}`,
    file: new File(['x'], name, { type: 'video/mp4' }),
    ...over,
  } as VideoEntry
}

beforeAll(() => {
  // jsdom has no object URLs.
  URL.createObjectURL = () => `blob:test/${++n}`
})

beforeEach(() => {
  setActivePinia(createPinia())
  useMediaWallStore().clearAll()
  useSlideshowStore().items.splice(0)
})

describe('adding library videos to the wall', () => {
  it('cascades tiles from the middle, in each video\'s shape, and keeps them for next time', async () => {
    const wall = useMediaWallStore()
    const added = wall.addFromLibrary([entry('a.mp4', { width: 1080, height: 1920 }), entry('b.mp4')], { w: 1000, h: 700 })
    expect(added).toHaveLength(2)
    expect(added.map(t => t.label)).toEqual(['a', 'b'])
    expect(added[0].width).toBeLessThan(added[0].height)
    expect(added[1].width / added[1].height).toBeCloseTo(16 / 9, 1)
    expect(added.every(t => wall.fresh.has(t.id))).toBe(true)
    expect(added[1].zIndex).toBeGreaterThan(added[0].zIndex)

    await nextTick()
    const saved = JSON.parse(localStorage.getItem(KEYS.wallItems.key)!)
    expect(saved.map((t: { lib: unknown, src: string }) => [t.lib, t.src])).toEqual([
      [{ path: 'Videos/a.mp4', name: 'a.mp4' }, ''],
      [{ path: 'Videos/b.mp4', name: 'b.mp4' }, ''],
    ])
  })

  it('places them on the open wall, else about the window', () => {
    const wall = useMediaWallStore()
    wall.setBounds({ w: 360, h: 640 })
    const [phone] = wall.addFromLibrary([entry('a.mp4')])
    expect(phone.x + phone.width).toBeLessThanOrEqual(360 - 8)
    wall.setBounds(null)
    const [desk] = wall.addFromLibrary([entry('b.mp4')])
    expect(desk.x + desk.width).toBeLessThanOrEqual(window.innerWidth)
  })

  it('a tile never comes out wider than a phone\'s wall', () => {
    expect(fitToWall({ w: 300, h: 600 }, 426, 240).w).toBe(284)
    const pos = cascadeOnWall({ w: 300, h: 600 }, 3, 284, 160)
    expect(pos.x).toBe(8)
  })
})

describe('adding library videos to the slideshow', () => {
  it('adds them at the end, from the first slide when it was empty, and keeps them for next time', async () => {
    const show = useSlideshowStore()
    show.currentIndex.value = 4
    expect(show.addFromLibrary([entry('a.mp4'), entry('b.mp4')])).toBe(2)
    expect(show.items.map(i => i.label)).toEqual(['a', 'b'])
    expect(show.currentIndex.value).toBe(0)

    await nextTick()
    const saved = JSON.parse(localStorage.getItem(KEYS.slideshowItems.key)!)
    expect(saved.map((i: { lib: { name: string } }) => i.lib.name)).toEqual(['a.mp4', 'b.mp4'])
  })
})
