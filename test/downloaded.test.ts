import { beforeEach, describe, expect, it } from 'vitest'
import { markDownloaded, markFromJob, parseDownloaded } from '~/lib/downloaded'
import { KEYS } from '~/lib/persist'

describe('downloaded marks (pure)', () => {
  it('a finished download marks the topic downloaded', () => {
    const map = markFromJob({}, 42, { phase: 'done' }, ['Clip.funscript', 'Clip.mp4'], 1000)
    expect(map['42']).toEqual({ at: 1000, files: ['Clip.funscript', 'Clip.mp4'] })
  })

  it('a failed or cancelled download does not mark it', () => {
    expect(markFromJob({}, 42, { phase: 'error' }, ['Clip.mp4'], 1)).toEqual({})
    expect(markFromJob({}, 42, { phase: 'video' }, [], 1)).toEqual({})
    expect(markFromJob({}, undefined, { phase: 'done' }, ['Clip.mp4'], 1)).toEqual({})
  })

  it('a second download keeps the first one\'s files and the newer time, names only', () => {
    const a = markDownloaded({}, 7, ['A.mp4'], 1)
    const b = markDownloaded(a, 7, ['C:/Users/me/Videos/A (2).mp4', 'A.mp4'], 2)
    expect(b['7']).toEqual({ at: 2, files: ['A.mp4', 'A (2).mp4'] })
  })

  it('old data without the key loads', () => {
    expect(parseDownloaded(undefined)).toEqual({})
    expect(parseDownloaded(null)).toEqual({})
    expect(parseDownloaded([1, 2])).toEqual({})
    expect(parseDownloaded({ 5: { at: 9 }, x: { at: 1, files: [] }, 6: 'junk', 8: { at: 'no' } })).toEqual({ 5: { at: 9, files: [] } })
  })
})

describe('downloaded marks (stored)', () => {
  beforeEach(() => localStorage.clear())

  it('is a data key, so Backup carries it', () => {
    expect(KEYS.esDownloaded.kind).toBe('data')
  })
})
