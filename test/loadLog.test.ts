import { beforeEach, describe, expect, it, vi } from 'vitest'
import { beginLoad, clearLoadNotes, endLoad, formatLoads, loadNotes, noteHydrate, noteScan, storageKind } from '../src/lib/android/loadLog'

let said: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  clearLoadNotes()
  said = vi.spyOn(console, 'info').mockImplementation(() => {})
})

describe('library load timings', () => {
  it('says where a folder lives without its path', () => {
    expect(storageKind('content://com.android.externalstorage.documents/tree/primary%3AMovies%2FPrivate')).toBe('com.android.externalstorage.documents (built-in storage)')
    expect(storageKind('content://com.android.externalstorage.documents/tree/1A2B-3C4D%3AClips')).toBe('com.android.externalstorage.documents (card or drive)')
    expect(storageKind('content://com.example.share/tree/secret%2Ffolder')).toBe('com.example.share')
    expect(storageKind('nonsense')).toBe('unknown')
    for (const uri of ['content://com.android.externalstorage.documents/tree/primary%3AMovies%2FPrivate', 'content://com.example.share/tree/secret%2Ffolder'])
      expect(storageKind(uri)).not.toMatch(/Movies|Private|secret|folder/)
  })

  it('formats a load with its scans, counts and times only', () => {
    const note = beginLoad('start')
    noteScan({ files: 5231, got: 5231, failedDirs: 1, nativeMs: 26000, wallMs: 28100, firstBatchMs: 300, storage: storageKind('content://com.android.externalstorage.documents/tree/primary%3AMovies') })
    Object.assign(note, { folders: 1, files: 5231, listed: 3010, readMs: 28400, buildMs: 310, cacheMs: 80, shownAt: 30100, snapshot: 'none' })
    endLoad(note, 28800)
    noteHydrate(4, 2990, 20)
    noteHydrate(99, 0, 0) // a second one belongs to no load: ignored
    const text = formatLoads()
    expect(text).toContain('start, folders read · 28,800 ms · list shown 30,100 ms after the app started · 1 folder, 5,231 files, 3,010 listed · saved listing: none')
    expect(text).toContain('reading 28,400 ms · building the list 310 ms (caches 80 ms) · saved info 4 ms · lengths: 2,990 known, 20 to read')
    expect(text).toContain('folder 1: 5,231 files, listing 26,000 ms, to the page 2,100 ms, first files after 300 ms, 1 unreadable folder, com.android.externalstorage.documents (built-in storage)')
    expect(text).not.toContain('Movies')
    expect(said).toHaveBeenCalledTimes(1)
  })

  it('keeps the last few loads', () => {
    for (let i = 0; i < 12; i++)
      beginLoad('rescan')
    expect(loadNotes().length).toBe(8)
    clearLoadNotes()
    expect(formatLoads()).toBe('(none this run)')
  })
})
