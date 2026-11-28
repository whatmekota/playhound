import type { Clip, ClipList } from '~/lib/clips'
import { describe, expect, it } from 'vitest'
import { clipListsForPlugin, clipsForPlugin } from '~/plugins/api9'

const clip = (id: string, videoName: string, start: number, end: number, createdAt: number): Clip => ({ id, videoName, start, end, label: `${id} label`, createdAt })

describe('plugin API 9: clips', () => {
  const clips = [clip('a', 'one.mp4', 10, 20, 1), clip('b', 'two.mp4', 3.5, 9, 3), clip('c', 'one.mp4', 40, 44, 2)]

  it('gives every clip, newest first, with the library video it is a stretch of', () => {
    const out = clipsForPlugin(clips)
    expect(out.map(c => c.id)).toEqual(['b', 'c', 'a'])
    expect(out[0]).toEqual({ id: 'b', videoId: 'two.mp4', label: 'b label', start: 3.5, end: 9, createdAt: 3 })
  })

  it('hands out copies, not the store\'s own clips', () => {
    const out = clipsForPlugin(clips)
    out[0].start = 99
    expect(clips[1].start).toBe(3.5)
  })

  it('gives the lists in order, holding only clips that are there', () => {
    const lists: ClipList[] = [{ id: 'l1', name: 'Best', clipIds: ['c', 'gone', 'a'], createdAt: 5 }]
    const out = clipListsForPlugin(lists, clips)
    expect(out).toEqual([{ id: 'l1', name: 'Best', clipIds: ['c', 'a'], createdAt: 5 }])
    out[0].clipIds.push('b')
    expect(lists[0].clipIds).toEqual(['c', 'gone', 'a'])
  })
})
