import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { KEYS } from '~/lib/persist'
import { useClipStore } from '~/stores/clipStore'

describe('clipStore', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('saves a clip, in order, and keeps it across a reload', async () => {
    const clips = useClipStore()
    const c = clips.add('v.mp4', 30, 12)!
    expect(c).toMatchObject({ videoName: 'v.mp4', start: 12, end: 30, label: '0:12–0:30' })
    clips.add('v.mp4', 2, 6, 'Intro')
    expect(clips.forVideo('v.mp4').map(x => x.label)).toEqual(['Intro', '0:12–0:30'])
    expect(clips.add('v.mp4', 5, 5.2)).toBeNull()
    expect(clips.findSame('v.mp4', 12.01, 29.99)?.id).toBe(c.id)

    await nextTick()
    setActivePinia(createPinia())
    expect(useClipStore().forVideo('v.mp4')).toHaveLength(2)
    expect(JSON.parse(localStorage.getItem(KEYS.clips.key)!).clips).toHaveLength(2)
  })

  it('renames, but not to nothing', () => {
    const clips = useClipStore()
    const c = clips.add('v.mp4', 1, 4)!
    clips.rename(c.id, '  Drop  ')
    expect(clips.byId.get(c.id)?.label).toBe('Drop')
    clips.rename(c.id, '   ')
    expect(clips.byId.get(c.id)?.label).toBe('Drop')
  })

  it('deletes a clip from its lists, and Undo puts it back where it was', () => {
    const clips = useClipStore()
    const [a, b, c] = [clips.add('v.mp4', 1, 4)!, clips.add('v.mp4', 5, 9)!, clips.add('w.mp4', 1, 4)!]
    const one = clips.createList('One', [a.id, b.id, c.id])
    const two = clips.createList('Two', [b.id])
    const removed = clips.remove(b.id)!
    expect(clips.byId.has(b.id)).toBe(false)
    expect(clips.lists.find(l => l.id === one.id)!.clipIds).toEqual([a.id, c.id])
    expect(clips.lists.find(l => l.id === two.id)!.clipIds).toEqual([])
    clips.restore(removed)
    expect(clips.byId.get(b.id)?.label).toBe(b.label)
    expect(clips.lists.find(l => l.id === one.id)!.clipIds).toEqual([a.id, b.id, c.id])
    expect(clips.lists.find(l => l.id === two.id)!.clipIds).toEqual([b.id])
  })

  it('keeps a list in the order it is given, each clip once', () => {
    const clips = useClipStore()
    const [a, b, c] = [clips.add('v.mp4', 1, 4)!, clips.add('v.mp4', 5, 9)!, clips.add('w.mp4', 1, 4)!]
    const l = clips.createList('Mix')
    expect(clips.addToList(l.id, [c.id, a.id, c.id, 'nope'])).toBe(2)
    expect(clips.addToList(l.id, [a.id, b.id])).toBe(1)
    const ids = () => clips.lists.find(x => x.id === l.id)!.clipIds
    expect(ids()).toEqual([c.id, a.id, b.id])
    clips.moveInList(l.id, 2, 0)
    expect(ids()).toEqual([b.id, c.id, a.id])
    clips.removeFromList(l.id, c.id)
    expect(ids()).toEqual([b.id, a.id])

    const gone = clips.deleteList(l.id)!
    expect(clips.lists).toHaveLength(0)
    expect(clips.clips).toHaveLength(3)
    clips.restoreList(gone)
    expect(ids()).toEqual([b.id, a.id])
  })

  it('follows a video that was renamed', () => {
    const clips = useClipStore()
    clips.add('old.mp4', 1, 4)
    clips.add('other.mp4', 1, 4)
    clips.renameVideo('old.mp4', 'new name.mp4')
    expect(clips.forVideo('old.mp4')).toHaveLength(0)
    expect(clips.forVideo('new name.mp4')).toHaveLength(1)
    expect(clips.forVideo('other.mp4')).toHaveLength(1)
  })
})
